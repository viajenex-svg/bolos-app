#!/usr/bin/env python3
"""
Delícias do Aleff — servidor do app (PWA) + painel administrativo.

  http://<ip>:8001/         → app de delivery
  http://<ip>:8001/painel   → painel (PIN)
  http://<ip>:8001/api/...  → API

Só usa a biblioteca padrão. PIL é opcional (regenera ícones ao trocar o logo).
"""

import base64
import contextlib
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import secrets
import smtplib
import threading
import time
import urllib.error
import urllib.request
import uuid
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlencode, urlparse

try:
    from PIL import Image, ImageDraw
except Exception:  # pragma: no cover
    Image = None

# Web Push é opcional: no Termux (sem as libs) o app funciona, só sem avisos.
try:
    from pywebpush import webpush as _webpush, WebPushException as _WebPushException
except Exception:  # pragma: no cover
    _webpush = None

    class _WebPushException(Exception):
        pass

# Fuso horário da loja: o horário de funcionamento e o "hoje" do caixa usam
# time.localtime(), que segue o relógio do servidor. Render e Fly rodam em UTC,
# então fixamos São Paulo aqui (o TZ do ambiente, se existir, tem prioridade).
os.environ.setdefault('TZ', 'America/Sao_Paulo')
try:
    time.tzset()
except AttributeError:      # não existe no Windows; nos servidores Linux existe
    pass

BASE = os.path.dirname(os.path.abspath(__file__))
DATA_PATH = os.path.join(BASE, 'data.json')
UPLOAD_DIR = os.path.join(BASE, 'uploads')
ICON_DIR = os.path.join(BASE, 'icons')
PIN = os.environ.get('SC_PIN', '1234')   # PIN inicial de um banco novo; o atual fica no banco
PORT = int(os.environ.get('SC_PORT') or os.environ.get('PORT') or '8002')
LOCK = threading.RLock()

# envio do PIN por e-mail ("Esqueci o PIN" no painel). Configure no servidor:
#   SMTP_HOST, SMTP_PORT (587/465), SMTP_USER, SMTP_PASS, SMTP_FROM (opcional)
# SMTP_SECURE=1 usa SSL direto (porta 465); senão STARTTLS.
SMTP_HOST = os.environ.get('SMTP_HOST', '').strip()
SMTP_PORT = int(os.environ.get('SMTP_PORT') or '587')
SMTP_USER = os.environ.get('SMTP_USER', '').strip()
SMTP_PASS = os.environ.get('SMTP_PASS', '')
SMTP_FROM = os.environ.get('SMTP_FROM', '').strip() or SMTP_USER
SMTP_SECURE = os.environ.get('SMTP_SECURE', '').strip().lower() in ('1', 'true', 'sim')

MAX_BODY = 8 * 1024 * 1024      # 8 MB
MAX_UPLOAD = 4 * 1024 * 1024    # 4 MB de imagem

# notificações push (avisos de "a caminho" e "entregue" com o app fechado)
PUSH_TTL = 3600                 # push válido por 1 h na fila do serviço
PUSH_MAX_SUBS = 5               # aparelhos por pedido
_BROADCAST_MAX = 2000           # aparelhos que recebem avisos da loja
PUSH_CONTACT = (os.environ.get('PUSH_CONTACT', '').strip()
                or 'mailto:contato@deliciasdoaleff.com')

# aviso pelo WhatsApp do cliente via ponte bolos-wa (Baileys, não-oficial).
# WA_SERVICE_URL = endereço da ponte; WA_TOKEN = segredo compartilhado.
# WA_STATUSES = etapas que geram aviso (padrão: 3 = a caminho / pronta).
WA_URL = os.environ.get('WA_SERVICE_URL', '').strip().rstrip('/')
WA_TOKEN = os.environ.get('WA_TOKEN', '').strip()
WA_STATUSES = set()
for _s in (os.environ.get('WA_STATUSES') or '3').split(','):
    if _s.strip().isdigit():
        WA_STATUSES.add(int(_s.strip()))

# --- persistência -------------------------------------------------------
# Sem DATABASE_URL (Termux) usa data.json + uploads/ como sempre.
# Com DATABASE_URL (Render + Neon) guarda o estado e as fotos no Postgres.
DB_URL = os.environ.get('DATABASE_URL', '').strip()
DB_MODE = bool(DB_URL)
SEED_PATH = os.path.join(BASE, 'data.seed.json')
_db_local = threading.local()

# geocodificação (ViaCEP + Nominatim) — tudo grátis, sem chave
GEO_UA = 'DeliciasDoAleffDelivery/1.0 (app local)'
GEO_TIMEOUT = 4
GEO_TTL = 30 * 86400            # cache positivo: 30 dias
GEO_FAIL_TTL = 3600             # cache negativo: 1 h
GEO_MIN_INTERVAL = 1.1          # 1 req/s no Nominatim (política do serviço)
GEO_CACHE_PATH = os.path.join(BASE, 'geo-cache.json')
GEO_LOCK = threading.RLock()    # cache em memória/disco
GEO_RATE = threading.Lock()     # serializa chamadas ao Nominatim
_geo_cache = None
_geo_last = [0.0]
_geo_hits = {}

# rastreio do motoboy — arquivo separado: ping de GPS não regrava o data.json
TRACK_PATH = os.path.join(BASE, 'tracking.json')
TRACK_LOCK = threading.RLock()
TRACK_TTL = 3600                 # entrega encerrada fica 1 h no arquivo
TRACK_STALE = 45                 # sem ping por 45 s = "sem sinal"
TRACK_KEEP = 300                 # mesmo limite de pedidos guardados
ROUTE_FAIL_TTL = 600             # rota falhou: tenta de novo em 10 min
OSRM_URL = 'https://router.project-osrm.org/route/v1/driving/%f,%f;%f,%f'
ARC_GIS_URL = ('https://geocode.arcgis.com/arcgis/rest/services/'
               'World/GeocodeServer/findAddressCandidates')
_track_mem = None
_route_locks = {}

# aviso "a 1 minuto" — calculado no servidor, uma vez por pedido
NEAR_ALERT = (os.environ.get('NEAR_ALERT', '1').strip().lower()
              not in ('0', 'false', 'off', 'no'))
NEAR_INTERVAL = 5          # varredura a cada 5 s
NEAR_STALE_S = 90          # courier sem ping há mais que isso: ignora
NEAR_TRIGGER_S = 72        # ~1 min + margem
NEAR_TRIGGER_M = 200       # fallback: 200 m restantes
NEAR_DEBOUNCE_S = 5        # exige 2 varreduras seguidas dentro do limiar
NEAR_FALLBACK_KMH = 25     # velocidade média quando não há rota/speed
NEAR_ROAD_FACTOR = 1.3     # linha reta → estrada (igual ao frete por km)
_near_acts = {}            # num -> último ping visto (só nesta instância)
_near_cand = {}            # num -> ts da 1ª varredura dentro do limiar
_near_lock = threading.Lock()

DEFAULT_DELIVERY = {
    'mode': 'fixed',            # 'fixed' (taxa da loja) | 'km' (base + por km)
    'base': 3.0,
    'perKm': 2.0,
    'minFee': 6.9,
    'maxKm': 0.0,               # 0 = usa o teto de segurança abaixo
    'roadFactor': 1.3,          # linha reta → estrada
}

# Teto de segurança quando a loja não configura maxKm. Sem ele, um CEP de
# outro estado era aceito e gerava taxa de milhares de reais (e Pix cobrado).
try:
    SAFETY_MAX_KM = float(os.environ.get('SC_MAX_KM') or 40.0)
except ValueError:
    SAFETY_MAX_KM = 40.0

DEFAULT_BANNERS = [
    {'tag': 'Feito no dia', 'title': 'BOLOS', 'off': 'CASEIROS',
     'sub': 'encomende o seu', 'btn': 'Pedir agora',
     'img': 'img/banner-bolos.webp', 'active': True, 'price': 0},
]

BANNER_FIELDS = (('tag', 24), ('title', 40), ('off', 20), ('sub', 60),
                 ('btn', 24), ('img', 200), ('pname', 60))

# anúncio em pop-up mostrado ao cliente (configurado no painel)
DEFAULT_POPUP = {
    'active': False, 'title': '', 'text': '', 'img': '', 'btn': '',
    'goto': 'all', 'freq': 'day',
}
POPUP_FIELDS = (('title', 40), ('text', 120), ('img', 200), ('btn', 24))
# categorias do cardápio (editáveis no painel: criar, renomear e excluir)
DEFAULT_CATS = [
    {'id': 'bolos', 'label': 'Bolos', 'short': ''},
    {'id': 'fatias', 'label': 'Fatias', 'short': ''},
    {'id': 'tortas', 'label': 'Tortas', 'short': ''},
    {'id': 'doces', 'label': 'Docinhos', 'short': 'Doces'},
    {'id': 'kits', 'label': 'Kits festa', 'short': 'Kits'},
    {'id': 'bebidas', 'label': 'Bebidas', 'short': ''},
]

DEFAULT_EXTRAS = [
    {'id': 'vela', 'label': 'Vela de aniversário', 'price': 0.0},
    {'id': 'choco', 'label': 'Chocolate extra', 'price': 8.0},
    {'id': 'morango', 'label': 'Morangos frescos', 'price': 12.0},
    {'id': 'cartao', 'label': 'Cartãozinho', 'price': 0.0},
    {'id': 'presente', 'label': 'Embalagem de presente', 'price': 5.0},
    {'id': 'talheres', 'label': 'Talheres e guardanapos', 'price': 0.0},
    {'id': 'sache', 'label': 'Sachês (açúcar/adoçante)', 'price': 0.0},
]

# tamanhos do produto (acréscimo no preço)
DEFAULT_SIZES = [
    {'id': 'p', 'label': 'Pequeno · 12 fatias', 'extra': 0.0},
    {'id': 'm', 'label': 'Médio · 20 fatias', 'extra': 40.0},
    {'id': 'g', 'label': 'Grande · 30 fatias', 'extra': 80.0},
]

# horário de funcionamento: índice 0 = domingo ... 6 = sábado
DAY_NAMES = ('Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado')
DEFAULT_SCHEDULE = [
    {'closed': True,  'from': '09:00', 'to': '19:00'},   # dom
    {'closed': False, 'from': '09:00', 'to': '19:00'},   # seg
    {'closed': False, 'from': '09:00', 'to': '19:00'},   # ter
    {'closed': False, 'from': '09:00', 'to': '19:00'},   # qua
    {'closed': False, 'from': '09:00', 'to': '19:00'},   # qui
    {'closed': False, 'from': '09:00', 'to': '19:00'},   # sex
    {'closed': False, 'from': '09:00', 'to': '19:00'},   # sáb
]

# encomendas agendadas (Loja → Encomendas): horários de 30 em 30 min
DEFAULT_SCHED = {
    'on': True,        # aceita agendamento no checkout
    'leadMin': 120,    # antecedência mínima, em minutos
    'slotCap': 2,      # encomendas por horário (0 = sem limite)
    'pickup': True,    # "retirar na loja"
}
SCHED_STEP = 30        # intervalo entre horários oferecidos
SCHED_DAYS = 7         # hoje + 6 dias


def _hm(v):
    """'18:30' -> minutos desde a meia-noite (None se inválido)."""
    m = re.match(r'^\s*(\d{1,2}):(\d{2})\s*$', str(v or ''))
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    if h > 23 or mi > 59:
        return None
    return h * 60 + mi


def _fmt_hm(minutes):
    return '%02d:%02d' % (minutes // 60, minutes % 60)


def _nice_hm(hm):
    h, m = hm.split(':')
    return h + 'h' + (m if m != '00' else '')


def schedule_cfg(st):
    raw = st.get('schedule')
    out = []
    for i in range(7):
        d = raw[i] if isinstance(raw, list) and i < len(raw) and isinstance(raw[i], dict) else {}
        base = DEFAULT_SCHEDULE[i]
        f = _hm(d.get('from'))
        t = _hm(d.get('to'))
        out.append({'closed': bool(d['closed']) if 'closed' in d else base['closed'],
                    'from': _fmt_hm(f if f is not None else _hm(base['from'])),
                    'to': _fmt_hm(t if t is not None else _hm(base['to']))})
    return out


def is_open_now(st):
    if not st.get('hoursAuto'):
        return bool(st.get('open', True))
    sched = schedule_cfg(st)
    tm = time.localtime()
    now = tm.tm_hour * 60 + tm.tm_min
    today = (tm.tm_wday + 1) % 7          # Python: segunda = 0 → domingo = 0
    yesterday = (today - 1) % 7
    d = sched[today]
    if not d['closed']:
        f, t = _hm(d['from']), _hm(d['to'])
        if f < t and f <= now < t:
            return True
        if f > t and now >= f:            # fecha depois da meia-noite
            return True
    y = sched[yesterday]
    if not y['closed']:
        f, t = _hm(y['from']), _hm(y['to'])
        if f > t and now < t:             # madrugada que pertence ao dia anterior
            return True
    return False


def sched_cfg(st):
    """Config de encomendas agendadas, com defaults para data.json antigo."""
    cfg = dict(DEFAULT_SCHED)
    d = st.get('sched') if isinstance(st, dict) else None
    if isinstance(d, dict):
        if 'on' in d:
            cfg['on'] = d.get('on') is not False
        if 'pickup' in d:
            cfg['pickup'] = d.get('pickup') is not False
        try:
            cfg['leadMin'] = max(0, min(10080, int(d.get('leadMin', cfg['leadMin']))))
        except (TypeError, ValueError):
            pass
        try:
            cfg['slotCap'] = max(0, min(50, int(d.get('slotCap', cfg['slotCap']))))
        except (TypeError, ValueError):
            pass
    return cfg


def sched_day_slots(st, wd):
    """Horários (de 30 em 30 min) de um dia da semana — 0 = domingo."""
    d = schedule_cfg(st)[wd]
    if d['closed']:
        return []
    f, t = _hm(d['from']), _hm(d['to'])
    if f is None or t is None:
        return []
    if t <= f:
        t += 1440                     # fecha depois da meia-noite
    out, m = [], f
    while m < min(t, 1440):
        out.append(_fmt_hm(m))
        m += SCHED_STEP
    return out


def sched_days(data, st, now=None):
    """Próximos dias com os horários ainda disponíveis para encomenda."""
    cfg = sched_cfg(st)
    now = int(time.time()) if now is None else now
    tm = time.localtime(now)
    midnight = time.mktime((tm.tm_year, tm.tm_mon, tm.tm_mday,
                            0, 0, 0, 0, 0, -1))
    lead = now + cfg['leadMin'] * 60
    counts = {}
    for o in data.get('orders') or []:
        sc = o.get('scheduled')
        if sc:
            counts[sc] = counts.get(sc, 0) + 1
    sched = schedule_cfg(st)
    out = []
    for i in range(SCHED_DAYS):
        lt = time.localtime(midnight + i * 86400)
        day = time.strftime('%Y-%m-%d', lt)
        wd = (lt.tm_wday + 1) % 7
        closed = sched[wd]['closed']
        slots = []
        if cfg['on'] and not closed:
            for hm in sched_day_slots(st, wd):
                ts = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday,
                                  int(hm[:2]), int(hm[3:]), 0, 0, 0, -1))
                if ts < lead:
                    continue
                left = None
                if cfg['slotCap'] > 0:
                    left = max(0, cfg['slotCap'] - counts.get(day + ' ' + hm, 0))
                    if left <= 0:
                        continue
                slots.append({'hm': hm, 'left': left})
        out.append({'day': day, 'wd': wd, 'closed': closed, 'slots': slots})
    return out


def sched_check(data, st, sched_str, now=None):
    """Valida 'YYYY-MM-DD HH:MM'. Devolve mensagem de erro ou '' se ok."""
    cfg = sched_cfg(st)
    if not cfg['on']:
        return 'o agendamento de encomendas está desativado'
    sc = str(sched_str or '').strip()[:16]
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$', sc)
    if not m:
        return 'horário de encomenda inválido'
    day, hm = sc[:10], sc[11:16]
    now = int(time.time()) if now is None else now
    target = next((d for d in sched_days(data, st, now)
                   if d['day'] == day), None)
    if target is None:
        return 'escolha uma data dos próximos %d dias' % SCHED_DAYS
    if target['closed']:
        return 'a loja não abre nesse dia'
    if all(s['hm'] != hm for s in target['slots']):
        if hm not in sched_day_slots(st, target['wd']):
            return 'escolha um horário dentro do funcionamento da loja'
        ts = time.mktime((int(day[:4]), int(day[5:7]), int(day[8:10]),
                          int(hm[:2]), int(hm[3:]), 0, 0, 0, -1))
        if ts < now + cfg['leadMin'] * 60:
            return 'a encomenda precisa de pelo menos %d min de antecedência' % cfg['leadMin']
        return 'esse horário já está cheio — escolha outro'
    return ''


def hours_text(st):
    if not st.get('hoursAuto'):
        return str(st.get('hours') or '')
    sched = schedule_cfg(st)
    parts = []
    i = 0
    while i < 7:
        d = sched[i]
        j = i
        while j + 1 < 7:
            n = sched[j + 1]
            if n['closed'] != d['closed']:
                break
            if not d['closed'] and (n['from'], n['to']) != (d['from'], d['to']):
                break
            j += 1
        label = DAY_NAMES[i] if i == j else '%s a %s' % (DAY_NAMES[i], DAY_NAMES[j])
        if d['closed']:
            parts.append('%s fechado' % label)
        else:
            parts.append('%s, %s às %s' % (label, _nice_hm(d['from']), _nice_hm(d['to'])))
        i = j + 1
    return ' · '.join(parts)

MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
    '.apk': 'application/vnd.android.package-archive',
}

PUBLIC_FILES_DENY = {'data.json', 'data.seed.json', 'server.py', 'geo-cache.json', 'tracking.json',
                     'dockerfile', 'deploy-fly.sh', 'fly.toml', 'render.yaml', 'requirements.txt',
                     'readme.md', 'license', 'build.py', 'docker-compose.yml', '.dockerignore'}
# Extensões que nunca são servidas (infra/código/config), mesmo com outro nome.
PUBLIC_EXT_DENY = ('.py', '.tmp', '.sh', '.toml', '.yaml', '.yml', '.env', '.md')


def sniff_image(raw):
    """Tipo real da imagem pelos bytes (o cliente não decide o Content-Type).

    Impede que um SVG/HTML suba disfarçado de PNG e execute script no site."""
    if raw[:3] == b'\xff\xd8\xff':
        return 'image/jpeg'
    if raw[:8] == b'\x89PNG\r\n\x1a\n':
        return 'image/png'
    if raw[:4] == b'RIFF' and raw[8:12] == b'WEBP':
        return 'image/webp'
    if raw[:6] in (b'GIF87a', b'GIF89a'):
        return 'image/gif'
    return ''

DEFAULT = {
    'store': {
        'name': 'Delícias do Aleff · Bolos',
        'tagline': 'Bolos caseiros, feitos no dia.',
        'logo': 'img/logo-bolos-mark.png',
        'fee': 6.9,
        'minOrder': 20.0,
        'whatsapp': '5511999999999',
        'open': True,
        'hours': 'Seg a Sáb, 9h às 19h',
        'hoursAuto': False,
        'schedule': [dict(d) for d in DEFAULT_SCHEDULE],
        'sched': dict(DEFAULT_SCHED),
        'address': 'Recife — PE',
        'originCep': '',
        'originLat': None,
        'originLon': None,
        'delivery': dict(DEFAULT_DELIVERY),
        'banners': [dict(b) for b in DEFAULT_BANNERS],
        'popup': dict(DEFAULT_POPUP),
        'extras': [dict(e) for e in DEFAULT_EXTRAS],
        'sizes': [dict(s) for s in DEFAULT_SIZES],
        'categories': [dict(c) for c in DEFAULT_CATS],
        'coupons': {'BOLO10': 0.10, 'FESTA15': 0.15},
    },
    'products': [
        {'id': 'bolo-choco', 'name': 'Bolo de Chocolate', 'cat': 'bolos', 'price': 89.9,
         'rating': 4.9, 'time': 'Encomenda · 1 dia', 'kcal': 0, 'tag': 'Mais pedido',
         'img': 'img/bolo-chocolate.webp', 'active': True, 'stock': 10,
         'sizes': ['p', 'm', 'g'],
         'desc': 'Massa de cacau 50% com recheio de brigadeiro cremoso e ganache por cima. Feito no dia da entrega.'},
        {'id': 'bolo-morango', 'name': 'Bolo de Morango', 'cat': 'bolos', 'price': 95.0,
         'rating': 4.9, 'time': 'Encomenda · 1 dia', 'kcal': 0, 'tag': 'Da casa',
         'img': 'img/bolo-morango.webp', 'active': True, 'stock': 8,
         'sizes': ['p', 'm', 'g'],
         'desc': 'Pão de ló fofinho, chantilly fresco e morangos picados entre as camadas. Leve e cremoso.'},
        {'id': 'bolo-cenoura', 'name': 'Bolo de Cenoura', 'cat': 'bolos', 'price': 69.9,
         'rating': 4.8, 'time': 'Encomenda · 1 dia', 'kcal': 0, 'tag': '',
         'img': 'img/bolo-cenoura.webp', 'active': True, 'stock': 12,
         'sizes': ['p', 'm', 'g'],
         'desc': 'Bolo de cenoura com pedaços, coberto com calda de chocolate meio amargo. O clássico da casa.'},
        {'id': 'redvelvet', 'name': 'Red Velvet', 'cat': 'bolos', 'price': 105.0,
         'rating': 5.0, 'time': 'Encomenda · 1 dia', 'kcal': 0, 'tag': 'Especial',
         'img': 'img/bolo-redvelvet.webp', 'active': True, 'stock': 6,
         'sizes': ['p', 'm', 'g'],
         'desc': 'Massa vermelha de cacau com cream cheese frosting e raspas de limão. Para ocasiões especiais.'},
        {'id': 'fatia-choco', 'name': 'Fatia de Chocolate', 'cat': 'fatias', 'price': 14.9,
         'rating': 4.9, 'time': '30–40 min', 'kcal': 380, 'tag': 'Quentinho',
         'img': 'img/fatia-chocolate.webp', 'active': True, 'stock': None,
         'sizes': [],
         'desc': 'Fatia generosa do bolo de chocolate com brigadeiro e ganache. Servida gelada.'},
        {'id': 'fatia-morango', 'name': 'Fatia de Morango', 'cat': 'fatias', 'price': 16.9,
         'rating': 4.8, 'time': '30–40 min', 'kcal': 360, 'tag': '',
         'img': 'img/fatia-morango.webp', 'active': True, 'stock': None,
         'sizes': [],
         'desc': 'Pão de ló, chantilly e morangos frescos em camadas. Doce na medida.'},
        {'id': 'torta-limao', 'name': 'Torta de Limão', 'cat': 'tortas', 'price': 18.9,
         'rating': 4.8, 'time': '30–40 min', 'kcal': 340, 'tag': '',
         'img': 'img/torta-limao.webp', 'active': True, 'stock': None,
         'sizes': [],
         'desc': 'Base de biscoito, creme de limão siciliano e merengue maçaricado. Azedinho do jeito certo.'},
        {'id': 'torta-maracuja', 'name': 'Torta de Maracujá', 'cat': 'tortas', 'price': 18.9,
         'rating': 4.7, 'time': '30–40 min', 'kcal': 350, 'tag': '',
         'img': 'img/torta-maracuja.webp', 'active': True, 'stock': None,
         'sizes': [],
         'desc': 'Creme de maracujá com calda de sementes e base de biscoito. Refrescante.'},
        {'id': 'brigadeiro', 'name': 'Brigadeiro Gourmet (6)', 'cat': 'doces', 'price': 18.0,
         'rating': 5.0, 'time': '30–40 min', 'kcal': 420, 'tag': 'Mais pedido',
         'img': 'img/docinhos.webp', 'active': True, 'stock': None,
         'desc': 'Seis brigadeiros de chocolate nobre enrolados à mão, com granulado belga.'},
        {'id': 'beijinho', 'name': 'Beijinho (6)', 'cat': 'doces', 'price': 16.0,
         'rating': 4.8, 'time': '30–40 min', 'kcal': 400, 'tag': '',
         'img': 'img/docinhos.webp', 'active': True, 'stock': None,
         'desc': 'Seis beijinhos de coco com cravo. Docinhos de festa feitos na casa.'},
        {'id': 'kit-festa', 'name': 'Kit Festa 20 pessoas', 'cat': 'kits', 'price': 249.0,
         'rating': 4.9, 'time': 'Encomenda · 2 dias', 'kcal': 0, 'tag': 'Festa',
         'img': 'img/kit-festa.webp', 'active': True, 'stock': 5,
         'sizes': [],
         'desc': 'Bolo médio, 40 docinhos sortidos, pratos, talheres e velas. Encomende com 2 dias.'},
        {'id': 'cafe', 'name': 'Café Coado 300 ml', 'cat': 'bebidas', 'price': 6.9,
         'rating': 4.7, 'time': '20–30 min', 'kcal': 90, 'tag': '',
         'img': 'img/bebida.webp', 'active': True, 'stock': None,
         'extras': [], 'sizes': [],
         'desc': 'Café coado na hora, torra média. Vem quente em copo térmico.'},
        {'id': 'refri', 'name': 'Refrigerante lata', 'cat': 'bebidas', 'price': 6.0,
         'rating': 4.5, 'time': '20–30 min', 'kcal': 140, 'tag': '',
         'img': 'img/bebida.webp', 'active': True, 'stock': None,
         'extras': [], 'sizes': [],
         'desc': 'Lata de 350 ml bem gelada — cola, guaraná ou laranja. Avise o sabor na observação.'},
    ],
    # Motoboys parceiros (opcional, ligado na aba Loja do painel). O pedido
    # escolhe um entregador e ganha o token permanente dele no link do app.
    'courier_cfg': {'on': False},
    'couriers': [],
    'orders': [],
}


# ----------------------------------------------------------------- dados

def _db_conn():
    """Conexão psycopg da thread (autocommit), reabrindo se tiver caído."""
    import psycopg
    conn = getattr(_db_local, 'conn', None)
    if conn is None or conn.closed:
        conn = psycopg.connect(DB_URL, connect_timeout=10,
                               autocommit=True, prepare_threshold=None)
        _db_local.conn = conn
    return conn


def _db_drop_conn():
    conn = getattr(_db_local, 'conn', None)
    _db_local.conn = None
    try:
        if conn is not None:
            conn.close()
    except Exception:
        pass


def db_execute(sql, params=()):
    """Executa SQL no Neon/Postgres com uma conexão por thread.

    O Neon suspende o compute quando fica ocioso; se a conexão cair, ela é
    descartada e a consulta é repetida uma vez com conexão nova.
    """
    conn = None
    for attempt in (1, 2):
        try:
            conn = _db_conn()
            with conn.cursor() as cur:
                cur.execute(sql, params)
                if cur.description:
                    return cur.fetchall()
                return None
        except Exception:
            _db_drop_conn()
            conn = None
            if attempt == 2:
                raise


# Cadeado do estado no banco. NÃO use advisory lock: o Neon entrega o Postgres
# atrás de um pgbouncer em modo transação, então o lock tomado numa conexão
# pode "sumir" no unlock (que cai em outra conexão do pool) e ficar preso para
# sempre — foi o que travou o painel em 2026-12-09. Aqui o cadeado é uma linha
# com validade (lease): a tomada é um único UPDATE atômico, que o pgbouncer
# entrega inteiro, e um processo morto só segura o cadeado até a validade passar.
TX_LEASE_SECS = 30
_STATE_TX_LOCK = threading.RLock()


def _tx_try_acquire(owner):
    rows = db_execute('''INSERT INTO app_state_lock (id, owner, expires)
        VALUES (1, %s, now() + make_interval(secs => %s))
        ON CONFLICT (id) DO UPDATE
          SET owner = EXCLUDED.owner, expires = EXCLUDED.expires
          WHERE app_state_lock.expires < now()
        RETURNING owner''', (owner, TX_LEASE_SECS))
    return bool(rows) and rows[0][0] == owner


def _tx_release(owner):
    db_execute('UPDATE app_state_lock SET expires = now() '
               'WHERE id = 1 AND owner = %s', (owner,))


@contextlib.contextmanager
def state_tx(timeout=15):
    """Seção crítica de leitura-modificação-gravação do estado.

    Dentro do bloco, load()/save() funcionam normalmente, mas nenhuma outra
    thread/instância mexe no estado até o save. Use em toda operação que
    depende do que acabou de ler (numeração de pedido, baixa de estoque,
    cupom) — sem isso, dois pedidos simultâneos se sobrescrevem.

    Mantenha o bloco curto: chamadas de rede (Mercado Pago, CEP) ficam fora.
    """
    with _STATE_TX_LOCK:
        owner = None
        if DB_MODE:
            owner = uuid.uuid4().hex
            deadline = time.time() + timeout
            while True:
                try:
                    if _tx_try_acquire(owner):
                        break
                except Exception:
                    _db_drop_conn()
                if time.time() >= deadline:
                    raise TimeoutError('estado do banco ocupado')
                time.sleep(0.05)
        try:
            yield
        finally:
            if owner is not None:
                try:
                    _tx_release(owner)
                except Exception:
                    pass



def _seed_data():
    """Estado inicial do banco: data.seed.json (sem pedidos) ou o DEFAULT."""
    if os.path.exists(SEED_PATH):
        try:
            with open(SEED_PATH, encoding='utf-8') as f:
                seed = json.load(f)
            seed['orders'] = []
            return seed
        except Exception:
            pass
    return json.loads(json.dumps(DEFAULT))


def db_init():
    """Cria as tabelas e grava o catálogo inicial, se o banco estiver vazio."""
    if not DB_MODE:
        return
    db_execute('''CREATE TABLE IF NOT EXISTS app_state (
        id integer PRIMARY KEY,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now())''')
    db_execute('''CREATE TABLE IF NOT EXISTS uploads (
        name text PRIMARY KEY,
        mime text NOT NULL,
        content bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now())''')
    db_execute('''CREATE TABLE IF NOT EXISTS app_state_lock (
        id integer PRIMARY KEY,
        owner text NOT NULL,
        expires timestamptz NOT NULL)''')
    if not db_execute('SELECT 1 FROM app_state WHERE id = 1'):
        seed = _seed_data()
        db_execute('INSERT INTO app_state (id, data) VALUES (1, %s::jsonb)',
                   (json.dumps(seed, ensure_ascii=False),))
        print('  Neon ...... catálogo inicial gravado')
    n = _seed_uploads()
    if n:
        print('  Neon ...... %d foto(s) de uploads/ importada(s)' % n)


def _seed_uploads():
    """Primeira subida: leva as fotos da pasta uploads/ para o banco."""
    rows = db_execute('SELECT count(*) FROM uploads')
    if rows and rows[0][0]:
        return 0
    if not os.path.isdir(UPLOAD_DIR):
        return 0
    n = 0
    for name in sorted(os.listdir(UPLOAD_DIR)):
        full = os.path.join(UPLOAD_DIR, name)
        if name.startswith('.') or not os.path.isfile(full):
            continue
        ext = name.rsplit('.', 1)[-1].lower() if '.' in name else ''
        mime = {'webp': 'image/webp', 'png': 'image/png', 'jpg': 'image/jpeg',
                'jpeg': 'image/jpeg', 'gif': 'image/gif'}.get(ext,
                'application/octet-stream')
        try:
            with open(full, 'rb') as f:
                db_put_upload(name, mime, f.read())
            n += 1
        except Exception as e:
            print('  aviso: upload %s não importado (%s)' % (name, e))
    return n


def db_put_upload(name, mime, content):
    db_execute('''INSERT INTO uploads (name, mime, content) VALUES (%s, %s, %s)
        ON CONFLICT (name) DO UPDATE
        SET mime = EXCLUDED.mime, content = EXCLUDED.content''',
               (name, mime, content))


def db_get_upload(name):
    rows = db_execute('SELECT mime, content FROM uploads WHERE name = %s', (name,))
    if not rows:
        return None
    return rows[0][0], bytes(rows[0][1])


def save(data):
    with LOCK:
        if DB_MODE:
            db_execute('''INSERT INTO app_state (id, data, updated_at)
                VALUES (1, %s::jsonb, now())
                ON CONFLICT (id) DO UPDATE
                SET data = EXCLUDED.data, updated_at = now()''',
                       (json.dumps(data, ensure_ascii=False),))
            return
        tmp = DATA_PATH + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, DATA_PATH)


def load():
    with LOCK:
        if DB_MODE:
            rows = db_execute('SELECT data FROM app_state WHERE id = 1')
            if rows:
                data = rows[0][0]
            else:
                data = json.loads(json.dumps(DEFAULT))
                save(data)
        else:
            if not os.path.exists(DATA_PATH):
                save(DEFAULT)
            try:
                with open(DATA_PATH, encoding='utf-8') as f:
                    data = json.load(f)
            except Exception:
                data = json.loads(json.dumps(DEFAULT))
        data.setdefault('store', {})
        data.setdefault('admin', {})       # PIN atual e ajustes de segurança
        data.setdefault('products', [])
        data.setdefault('orders', [])
        data.setdefault('admin_push_subs', [])   # aparelhos do painel avisados de pedidos novos
        data.setdefault('broadcast_subs', [])    # aparelhos de clientes que aceitaram avisos
        data.setdefault('broadcast_log', [])     # últimos avisos enviados pelo painel
        data.setdefault('courier_cfg', {'on': False})
        data.setdefault('couriers', [])
        if not isinstance(data.get('courier_cfg'), dict):
            data['courier_cfg'] = {'on': False}
        if not isinstance(data.get('couriers'), list):
            data['couriers'] = []
        # Backup restaurado não traz tokens: gera um novo para cada entregador
        # que estiver sem (o link antigo deixa de valer, por segurança).
        fresh = False
        for c in data['couriers']:
            if not isinstance(c, dict):
                continue
            if not c.get('id'):
                c['id'] = uuid.uuid4().hex[:8]
                fresh = True
            if not c.get('token'):
                c['token'] = uuid.uuid4().hex
                fresh = True
            if not isinstance(c.get('push_subs'), list):
                c['push_subs'] = []
                fresh = True
        if fresh:
            save(data)
        return data


# --- PIN do painel ------------------------------------------------------
# O PIN nunca fica em texto plano no banco: guardamos o hash (PBKDF2-SHA256
# com salt) em data['admin']['pinHash']. Um banco antigo com o PIN cru em
# data['admin']['pin'] continua entrando e é migrado no primeiro login.
# SC_PIN só vale como valor inicial quando o banco ainda não tem PIN gravado.
_PIN_STATE = {'hash': None, 'ts': 0.0}
_PIN_STATE_LOCK = threading.Lock()
_PIN_TTL = 60                   # relê do banco a cada 1 min (Fly e Render dividem o banco)
_PIN_KDF_ITER = 120000
PIN_FAIL_MAX = 10               # erros por IP antes do bloqueio
PIN_FAIL_WINDOW = 900           # janela do bloqueio, em segundos (15 min)


def _pin_hash(pin):
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac('sha256', str(pin).encode('utf-8'), salt, _PIN_KDF_ITER)
    return 'pbkdf2$%d$%s$%s' % (_PIN_KDF_ITER, salt.hex(), dk.hex())


def _pin_matches_hash(pin, stored):
    try:
        algo, iters, salt_hex, dk_hex = str(stored or '').split('$')
        if algo != 'pbkdf2':
            return False
        dk = hashlib.pbkdf2_hmac('sha256', str(pin).encode('utf-8'),
                                 bytes.fromhex(salt_hex), int(iters))
        return hmac.compare_digest(dk.hex(), dk_hex)
    except (TypeError, ValueError):
        return False


def current_pin_hash():
    """Hash gravado no banco (cache de 1 min). PIN legado vira 'plain:...'."""
    with _PIN_STATE_LOCK:
        now = time.time()
        if _PIN_STATE['hash'] is None or now - _PIN_STATE['ts'] > _PIN_TTL:
            try:
                admin = (load().get('admin') or {})
                stored = str(admin.get('pinHash') or '')
                if not stored and admin.get('pin'):
                    stored = 'plain:%s' % admin['pin']
            except Exception:
                stored = _PIN_STATE['hash']
            # banco novo sem PIN gravado: vale o PIN inicial do ambiente
            if not stored:
                stored = 'plain:%s' % PIN
            _PIN_STATE['hash'] = stored
            _PIN_STATE['ts'] = now
        return _PIN_STATE['hash']


def _set_pin_cache(hash_value):
    with _PIN_STATE_LOCK:
        _PIN_STATE['hash'] = hash_value
        _PIN_STATE['ts'] = time.time()


def pin_matches(pin):
    stored = current_pin_hash()
    if stored.startswith('plain:'):
        ok = hmac.compare_digest(str(pin or ''), stored[6:])
        if ok:
            # PIN cru no banco: troca pelo hash agora que sabemos que é ele
            try:
                set_pin(stored[6:])
            except Exception as e:
                print('  aviso: não consegui migrar o PIN para hash (%s)' % e, flush=True)
        return ok
    return _pin_matches_hash(pin, stored)


def set_pin(new):
    """Grava o PIN como hash e zera os bloqueios por tentativa."""
    new = str(new)
    with state_tx():
        data = load()
        admin = data.setdefault('admin', {})
        admin['pinHash'] = _pin_hash(new)
        admin.pop('pin', None)
        admin['pinFails'] = {}
        save(data)
    _set_pin_cache(admin['pinHash'])


def smtp_ready():
    return bool(SMTP_HOST and SMTP_FROM)


def send_mail(to, subject, text):
    """Envia e-mail simples pelo SMTP configurado. Levanta exceção se falhar."""
    if not smtp_ready():
        raise RuntimeError('SMTP não configurado')
    msg = EmailMessage()
    msg['From'] = SMTP_FROM
    msg['To'] = to
    msg['Subject'] = subject
    msg.set_content(text)
    cls = smtplib.SMTP_SSL if SMTP_SECURE else smtplib.SMTP
    with cls(SMTP_HOST, SMTP_PORT, timeout=20) as s:
        if not SMTP_SECURE:
            s.starttls()
        if SMTP_USER:
            s.login(SMTP_USER, SMTP_PASS)
        s.send_message(msg)


COUPON_RULE_DEFAULT = {'active': True, 'until': '', 'maxUses': 0,
                       'uses': 0, 'minOrder': 0.0}


def coupon_rule(st, code):
    """Regra do cupom com defaults — instalações antigas só têm o percentual."""
    rules = st.get('couponRules') if isinstance(st, dict) else None
    r = rules.get(code) if isinstance(rules, dict) else None
    out = dict(COUPON_RULE_DEFAULT)
    if isinstance(r, dict):
        out['active'] = r.get('active') is not False
        until = str(r.get('until') or '')
        out['until'] = until if re.match(r'^\d{4}-\d{2}-\d{2}$', until) else ''
        try:
            out['maxUses'] = max(0, min(100000, int(r.get('maxUses') or 0)))
        except (TypeError, ValueError):
            out['maxUses'] = 0
        try:
            out['uses'] = max(0, int(r.get('uses') or 0))
        except (TypeError, ValueError):
            out['uses'] = 0
        try:
            out['minOrder'] = max(0.0, round(float(r.get('minOrder') or 0), 2))
        except (TypeError, ValueError):
            out['minOrder'] = 0.0
    return out


def coupon_public(st):
    """Cupons que o app pode mostrar: ativos, dentro da validade e com usos."""
    cps = st.get('coupons') if isinstance(st, dict) else None
    if not isinstance(cps, dict):
        return {}
    today = time.strftime('%Y-%m-%d')
    out = {}
    for code, pct in cps.items():
        try:
            pct = float(pct)
        except (TypeError, ValueError):
            continue
        r = coupon_rule(st, code)
        if not r['active'] or (r['until'] and today > r['until']):
            continue
        if r['maxUses'] and r['uses'] >= r['maxUses']:
            continue
        out[code] = pct
    return out


def bump_coupon_use(st, code):
    """Conta o uso do cupom no pedido que já passou na validação."""
    rules = st.get('couponRules')
    if not isinstance(rules, dict):
        rules = st['couponRules'] = {}
    r = coupon_rule(st, code)
    r['uses'] += 1
    rules[code] = r


def public_menu(data):
    st = data.get('store', {})
    store = {k: st.get(k) for k in (
        'name', 'tagline', 'logo', 'fee', 'minOrder', 'whatsapp',
        'open', 'hours', 'address', 'city', 'uf', 'originCep')}
    store['coupons'] = coupon_public(st)
    store['open'] = is_open_now(st)
    store['hours'] = hours_text(st)
    store['delivery'] = delivery_cfg(st)
    store['sched'] = sched_cfg(st)
    bans = banners_cfg(st)
    store['banners'] = [b for b in bans if b.get('active') is not False]
    store['popup'] = popup_cfg(st)
    store['extras'] = extras_cfg(st)
    store['sizes'] = sizes_cfg(st)
    store['categories'] = cats_cfg(st)
    products = []
    for p in data.get('products', []):
        if p.get('active') is False:
            continue
        products.append({k: p.get(k) for k in (
            'id', 'name', 'cat', 'price', 'rating', 'time', 'kcal', 'tag',
            'img', 'desc', 'stock', 'extras', 'sizes')})
    products.extend(banner_products(st, bans))
    store['popular'] = popular_ids(data, products)
    have_ids = {p['id'] for p in products}
    store['suggest'] = [pid for pid in suggest_cfg(st) if pid in have_ids]
    store['pixAuto'] = mp_public(data).get('on') is True
    # identificador de limpeza: quando muda, o app apaga no aparelho o
    # histórico de pedidos, o nome e os endereços salvos do cliente
    return {'store': store, 'products': products,
            'reset': data.get('reset_id') or '', 'ts': int(time.time())}


# ----------------------------------------------------------------- geo/frete

def delivery_cfg(st):
    """Config de frete com defaults — data.json antigo continua válido."""
    cfg = dict(DEFAULT_DELIVERY)
    d = st.get('delivery') if isinstance(st, dict) else None
    if isinstance(d, dict):
        if d.get('mode') in ('fixed', 'km'):
            cfg['mode'] = d['mode']
        for k in ('base', 'perKm', 'minFee'):
            try:
                cfg[k] = max(0.0, round(float(d[k]), 2))
            except (KeyError, TypeError, ValueError):
                pass
        try:
            cfg['maxKm'] = max(0.0, min(100.0, round(float(d['maxKm']), 1)))
        except (KeyError, TypeError, ValueError):
            pass
        try:
            cfg['roadFactor'] = max(1.0, min(3.0, round(float(d['roadFactor']), 2)))
        except (KeyError, TypeError, ValueError):
            pass
    return cfg


def cats_cfg(st, raw=None):
    """Categorias do cardápio (id fixo, nome e abreviação editáveis)."""
    src = raw if isinstance(raw, list) else (st.get('categories') if isinstance(st, dict) else None)
    if not isinstance(src, list):
        return [dict(c) for c in DEFAULT_CATS]
    out = []
    for c in src[:14]:
        if not isinstance(c, dict):
            continue
        label = str(c.get('label') or '').strip()[:30]
        if not label:
            continue
        cid = slug(c.get('id') or label)[:24] or ('cat%d' % (len(out) + 1))
        taken = {x['id'] for x in out}
        base, n = cid, 2
        while cid in taken:
            cid = '%s-%d' % (base, n)
            n += 1
        icon = str(c.get('icon') or '').strip()[:32]
        out.append({'id': cid, 'label': label, 'short': str(c.get('short') or '').strip()[:12],
                    'icon': icon})
    return out


def extras_cfg(st, raw=None):
    """Adicionais do produto (nome + preço), editáveis no painel."""
    src = raw if isinstance(raw, list) else (st.get('extras') if isinstance(st, dict) else None)
    if not isinstance(src, list):
        return [dict(e) for e in DEFAULT_EXTRAS]
    out = []
    for e in src[:12]:
        if not isinstance(e, dict):
            continue
        label = str(e.get('label') or '').strip()[:30]
        if not label:
            continue
        eid = slug(e.get('id') or label)
        taken = {x['id'] for x in out}
        base, n = eid, 2
        while eid in taken:
            eid = '%s-%d' % (base, n)
            n += 1
        try:
            price = max(0.0, min(500.0, round(float(e.get('price') or 0), 2)))
        except (TypeError, ValueError):
            price = 0.0
        out.append({'id': eid, 'label': label, 'price': price})
    return out


def sizes_cfg(st, raw=None):
    """Tamanhos do produto (nome + acréscimo), editáveis no painel."""
    src = raw if isinstance(raw, list) else (st.get('sizes') if isinstance(st, dict) else None)
    if not isinstance(src, list):
        return [dict(s) for s in DEFAULT_SIZES]
    out = []
    for s in src[:6]:
        if not isinstance(s, dict):
            continue
        label = str(s.get('label') or '').strip()[:20]
        if not label:
            continue
        sid = slug(s.get('id') or label)
        taken = {x['id'] for x in out}
        base, n = sid, 2
        while sid in taken:
            sid = '%s-%d' % (base, n)
            n += 1
        try:
            extra = max(0.0, min(500.0, round(float(s.get('extra') or 0), 2)))
        except (TypeError, ValueError):
            extra = 0.0
        out.append({'id': sid, 'label': label, 'extra': extra})
    return out


def _find_opt(options, key):
    """Acha um tamanho/adicional pelo id ou pelo nome, sem diferenciar caixa."""
    k = str(key or '').strip().lower()
    if not k:
        return None
    for o in options:
        if str(o.get('id') or '').lower() == k or str(o.get('label') or '').strip().lower() == k:
            return o
    return None


def item_price(p, st, size, extras):
    """Preço unitário calculado SEMPRE no servidor — o valor enviado pelo cliente é ignorado.

    Retorna (preço, tamanho_escolhido|None, adicionais_escolhidos).
    Só aceita tamanhos/adicionais permitidos para o produto; o resto é descartado.
    """
    base = float(p.get('price') or 0)
    ps, pe = p.get('sizes'), p.get('extras')
    all_sizes = sizes_cfg(st)
    all_extras = extras_cfg(st)
    allowed_sizes = all_sizes if not isinstance(ps, list) else [s for s in all_sizes if s['id'] in ps]
    allowed_extras = all_extras if not isinstance(pe, list) else [e for e in all_extras if e['id'] in pe]

    chosen = _find_opt(allowed_sizes, size)
    price = base + (float(chosen.get('extra') or 0) if chosen else 0.0)

    picked, seen = [], set()
    if isinstance(extras, list):
        for x in extras[:12]:
            e = _find_opt(allowed_extras, x)
            if e and e['id'] not in seen:
                seen.add(e['id'])
                picked.append(e)
                price += float(e.get('price') or 0)

    return round(max(0.0, price), 2), chosen, picked


def popular_cfg(st):
    """Ids fixados no painel para o bloco “Mais pedidos”, na ordem escolhida."""
    src = st.get('popular') if isinstance(st, dict) else None
    if not isinstance(src, list):
        return []
    out = []
    for pid in src[:20]:
        pid = str(pid or '').strip()[:40]
        if pid and pid not in out:
            out.append(pid)
    return out[:12]


def suggest_cfg(st):
    """Ids fixados no painel para “Que tal levar também?”, na ordem escolhida."""
    src = st.get('suggest') if isinstance(st, dict) else None
    if not isinstance(src, list):
        return []
    out = []
    for pid in src[:12]:
        pid = str(pid or '').strip()[:40]
        if pid and pid not in out:
            out.append(pid)
    return out[:6]


def sales_rank(data):
    """Ids de produto ordenados por unidades vendidas (todos os pedidos)."""
    sold = {}
    for o in data.get('orders', []):
        for it in o.get('items') or []:
            pid = it.get('pid')
            if not pid:
                continue
            try:
                q = max(0, int(it.get('qty') or 0))
            except (TypeError, ValueError):
                q = 0
            sold[pid] = sold.get(pid, 0) + q
    return [pid for pid, _ in sorted(sold.items(), key=lambda kv: -kv[1])]


def popular_ids(data, products):
    """Fila do “Mais pedidos”: fixados no painel primeiro, resto pelos mais vendidos."""
    have = {p['id'] for p in products}
    out = [pid for pid in popular_cfg(data.get('store', {})) if pid in have]
    for pid in sales_rank(data):
        if pid in have and pid not in out:
            out.append(pid)
    for p in products:  # completa com o catálogo, para nunca faltar
        if p['id'] not in out:
            out.append(p['id'])
    return out


def banners_cfg(st, raw=None):
    """Lista de banners da home, sanitizada (data.json antigo cai no padrão)."""
    src = raw if isinstance(raw, list) else (st.get('banners') if isinstance(st, dict) else None)
    if not isinstance(src, list):
        return [dict(b) for b in DEFAULT_BANNERS]
    out = []
    for b in src[:6]:
        if not isinstance(b, dict):
            continue
        item = {}
        for k, limit in BANNER_FIELDS:
            item[k] = str(b.get(k) or '').strip()[:limit]
        if not (item['title'] or item['off'] or item['sub'] or item['img'] or item['pname']):
            continue
        item['active'] = b.get('active') is not False
        goto = str(b.get('goto') or '').strip().lower()
        allowed = {'all'} | {c['id'] for c in cats_cfg(st)}
        item['goto'] = goto if goto in allowed else 'all'
        try:
            ar = float(b.get('ar') or 0)
        except (TypeError, ValueError):
            ar = 0
        item['ar'] = round(ar, 4) if 0.4 <= ar <= 4 else 0
        try:
            item['price'] = max(0.0, min(500.0, round(float(b.get('price') or 0), 2)))
        except (TypeError, ValueError):
            item['price'] = 0.0
        base = slug(item['pname'] or item['title'] or item['tag'] or item['off'] or 'banner')
        bid, n = base, 2
        taken = {x['id'] for x in out}
        while bid in taken:
            bid = '%s-%d' % (base, n)
            n += 1
        item['id'] = bid
        out.append(item)
    return out


def popup_cfg(st, raw=None):
    """Anúncio em pop-up do app, sanitizado. Sem título nem imagem = não aparece."""
    src = raw if isinstance(raw, dict) else (st.get('popup') if isinstance(st, dict) else None)
    if not isinstance(src, dict):
        src = {}
    item = {}
    for k, limit in POPUP_FIELDS:
        item[k] = str(src.get(k) or '').strip()[:limit]
    item['active'] = bool(src.get('active')) and bool(item['title'] or item['img'])

    goto = str(src.get('goto') or '').strip()
    allowed = {'all'} | {c['id'] for c in cats_cfg(st)}
    low = goto.lower()
    if low.startswith('p:') and re.match(r'^[a-z0-9_-]{1,60}$', low[2:]):
        item['goto'] = 'p:' + low[2:]
    else:
        item['goto'] = low if low in allowed else 'all'

    freq = src.get('freq')
    item['freq'] = freq if freq in ('day', 'session', 'always') else 'day'
    return item


def banner_products(st, bans=None):
    """Banners com preço > 0 também viram produto da categoria escolhida."""
    out = []
    for b in (bans if isinstance(bans, list) else banners_cfg(st)):
        # banner só vira produto quando tem nome de produto: banner puramente
        # visual (só imagem/tag) com preço não pode poluir o cardápio
        if b.get('active') is False or not b.get('price') or not b.get('pname'):
            continue
        name = b.get('pname') or b.get('title') or b.get('tag') or b.get('off') or 'Promoção'
        out.append({
            'id': 'bn_' + b['id'],
            'name': name[:60],
            'cat': b.get('goto') or 'all',
            'price': b['price'],
            'rating': 5.0,
            'time': '25–35 min',
            'kcal': 0,
            'tag': b.get('off') or b.get('tag') or 'Promoção',
            'img': b.get('img') or '',
            'desc': b.get('sub') or b.get('tag') or '',
            'stock': None,
            'banner': True,
        })
    return out


def norm_cep(s):
    digits = re.sub(r'\D', '', str(s or ''))
    if len(digits) != 8 or digits == '00000000':
        return ''
    return digits


def haversine_km(lat1, lon1, lat2, lon2):
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _geo_json(url):
    req = urllib.request.Request(url, headers={
        'User-Agent': GEO_UA,
        'Accept': 'application/json',
    })
    with urllib.request.urlopen(req, timeout=GEO_TIMEOUT) as res:
        return json.loads(res.read().decode('utf-8', 'replace'))


def viacep(cep):
    try:
        d = _geo_json('https://viacep.com.br/ws/%s/json/' % cep)
    except Exception:
        return None
    if not isinstance(d, dict) or d.get('erro'):
        return None
    street = str(d.get('logradouro') or '').strip()
    district = str(d.get('bairro') or '').strip()
    city = str(d.get('localidade') or '').strip()
    state = str(d.get('uf') or '').strip()
    if not city:
        return None
    return {'street': street, 'district': district, 'city': city, 'state': state}


def _inside_brazil(lat, lon):
    return -34.0 <= lat <= 6.0 and -74.5 <= lon <= -33.0


def nominatim(cep, addr=None):
    """CEP → lat/lon. Serializa as chamadas (política de 1 req/s do serviço)."""
    addr = addr or {}
    queries = [{'postalcode': cep, 'country': 'Brazil'}]
    if addr.get('street') and addr.get('city'):
        queries.append({'street': addr['street'],
                        'city': '%s, %s' % (addr['city'], addr.get('state') or ''),
                        'country': 'Brazil'})
    for q in queries:
        q = dict(q, format='json', limit='1', countrycodes='br')
        with GEO_RATE:
            wait = GEO_MIN_INTERVAL - (time.time() - _geo_last[0])
            if wait > 0:
                time.sleep(wait)
            try:
                res = _geo_json('https://nominatim.openstreetmap.org/search?' + urlencode(q))
            except Exception:
                res = None
            _geo_last[0] = time.time()
        if isinstance(res, list) and res:
            try:
                lat, lon = float(res[0]['lat']), float(res[0]['lon'])
            except (KeyError, TypeError, ValueError):
                continue
            if _inside_brazil(lat, lon):
                return lat, lon
    return None


def reverse_geo(lat, lon):
    """GPS → rua/bairro/cidade/UF/CEP pelo Nominatim reverso (grátis)."""
    out = {'ok': False, 'cep': '', 'addr': None, 'lat': lat, 'lon': lon,
           'reason': 'geo_unavailable'}
    if not _inside_brazil(lat, lon):
        out['reason'] = 'out_of_bounds'
        return out
    q = {'format': 'jsonv2', 'addressdetails': '1', 'zoom': '18',
         'accept-language': 'pt-BR', 'lat': '%.6f' % lat, 'lon': '%.6f' % lon}
    with GEO_RATE:
        wait = GEO_MIN_INTERVAL - (time.time() - _geo_last[0])
        if wait > 0:
            time.sleep(wait)
        try:
            d = _geo_json('https://nominatim.openstreetmap.org/reverse?' + urlencode(q))
        except Exception:
            d = None
        _geo_last[0] = time.time()
    if not isinstance(d, dict) or d.get('error'):
        return out
    a = d.get('address') or {}
    street = str(a.get('road') or a.get('pedestrian') or a.get('footway')
                 or a.get('path') or a.get('residential')
                 or a.get('service') or '').strip()
    district = str(a.get('suburb') or a.get('neighbourhood')
                   or a.get('city_district') or a.get('district')
                   or a.get('quarter') or '').strip()
    city = str(a.get('city') or a.get('town') or a.get('village')
               or a.get('municipality') or '').strip()
    iso = str(a.get('ISO3166-2-lvl4') or '').strip()
    state = iso[3:] if iso.startswith('BR-') else str(a.get('state_code') or '').strip()
    if not street and not city:
        return out
    out.update({'ok': True, 'reason': '', 'cep': norm_cep(a.get('postcode')),
                'addr': {'street': street, 'district': district,
                         'city': city, 'state': state}})
    return out


def arcgis_coords(cep, addr=None):
    """CEP → lat/lon no geocoder grátis da ArcGIS (fallback do Nominatim).

    O Nominatim não indexa várias ruas de Recife; a ArcGIS devolve ao menos o
    centro do CEP (nível de rua/bairro). Só aceita confiança alta.
    """
    addr = addr or {}
    city = str(addr.get('city') or '').strip()
    state = str(addr.get('state') or '').strip()
    place = ', '.join(p for p in (city, state, 'Brasil') if p)
    line = '%s-%s, %s' % (cep[:5], cep[5:], place)
    q = {'f': 'json', 'maxLocations': '3',
         'outFields': 'Addr_type', 'SingleLine': line}
    try:
        with GEO_RATE:
            wait = GEO_MIN_INTERVAL - (time.time() - _geo_last[0])
            if wait > 0:
                time.sleep(wait)
            try:
                d = _geo_json(ARC_GIS_URL + '?' + urlencode(q))
            except Exception:
                d = None
            _geo_last[0] = time.time()
    except Exception:
        d = None
    for c in ((d or {}).get('candidates') or []):
        try:
            lat = float((c.get('location') or {}).get('y'))
            lon = float((c.get('location') or {}).get('x'))
            score = float(c.get('score') or 0)
        except (TypeError, ValueError):
            continue
        if score >= 90 and _inside_brazil(lat, lon):
            return lat, lon
    return None


def _geo_store(cache):
    try:
        tmp = GEO_CACHE_PATH + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(cache, f, ensure_ascii=False)
        os.replace(tmp, GEO_CACHE_PATH)
    except Exception:
        pass


def _geo_all():
    global _geo_cache
    with GEO_LOCK:
        if _geo_cache is None:
            try:
                with open(GEO_CACHE_PATH, encoding='utf-8') as f:
                    _geo_cache = json.load(f)
            except Exception:
                _geo_cache = {}
            if not isinstance(_geo_cache, dict):
                _geo_cache = {}
        return _geo_cache


def resolve_cep(cep):
    """CEP → {addr, lat, lon, reason}. Usa cache em memória + disco."""
    cep = norm_cep(cep)
    if not cep:
        return {'addr': None, 'lat': None, 'lon': None, 'reason': 'invalid_cep'}

    now = int(time.time())
    cache = _geo_all()
    with GEO_LOCK:
        ent = cache.get(cep)
    if isinstance(ent, dict):
        # entrada sem coordenadas é tentada de novo em 1 h (pode ter sido
        # cacheada antes de existir o fallback da ArcGIS)
        ttl = GEO_FAIL_TTL if (ent.get('reason') or ent.get('lat') is None) else GEO_TTL
        if now - int(ent.get('ts') or 0) < ttl:
            return ent

    addr = viacep(cep)
    lat = lon = None
    if addr:
        coords = nominatim(cep, addr) or arcgis_coords(cep, addr)
        if coords:
            lat, lon = coords

    reason = '' if lat is not None else ('geocode_failed' if addr else 'cep_not_found')
    ent = {'ts': now, 'addr': addr, 'lat': lat, 'lon': lon, 'reason': reason}
    with GEO_LOCK:
        cache[cep] = ent
        if len(cache) > 2000:
            keep = sorted(cache.items(), key=lambda kv: kv[1].get('ts', 0))[-2000:]
            cache.clear()
            cache.update(keep)
        _geo_store(cache)
    return ent


def resolve_reverse(lat, lon):
    """GPS → {addr, cep, lat, lon, reason} com cache em memória + disco.

    Chave própria (rev:<lat>,<lon> arredondados a 4 casas ≈ 11 m) para não
    misturar com o cache de CEP. Fora do Brasil o cache nem é gravado.
    """
    rlat, rlon = round(lat, 4), round(lon, 4)
    key = 'rev:%.4f,%.4f' % (rlat, rlon)
    now = int(time.time())
    cache = _geo_all()
    with GEO_LOCK:
        ent = cache.get(key)
    if isinstance(ent, dict):
        ttl = GEO_TTL if ent.get('ok') else GEO_FAIL_TTL
        if now - int(ent.get('ts') or 0) < ttl:
            return ent

    ent = reverse_geo(rlat, rlon)
    if ent.get('reason') != 'out_of_bounds':
        ent = dict(ent, ts=now)
        with GEO_LOCK:
            cache[key] = ent
            if len(cache) > 2000:
                keep = sorted(cache.items(), key=lambda kv: kv[1].get('ts', 0))[-2000:]
                cache.clear()
                cache.update(keep)
            _geo_store(cache)
    return ent


_RL = {}
_RL_LOCK = threading.Lock()


def rate_ok(ip, limit=120, window=60):
    """Rate limit simples por IP nos endpoints públicos de geo."""
    now = time.time()
    with _RL_LOCK:
        hits = [t for t in _RL.get(ip, []) if now - t < window]
        hits.append(now)
        _RL[ip] = hits
        if len(_RL) > 500:
            for k in list(_RL)[:100]:
                _RL.pop(k, None)
        return len(hits) <= limit


def _pin_fails_prune(fails, now, max_ips=200):
    """Tira tentativas vencidas e limita o tamanho do registro persistido."""
    out = {}
    for k, ts in (fails or {}).items():
        keep = [float(t) for t in ts if now - float(t) < PIN_FAIL_WINDOW]
        if keep:
            out[str(k)] = keep[-PIN_FAIL_MAX:]
    if len(out) > max_ips:
        recent = sorted(out.items(), key=lambda kv: max(kv[1]), reverse=True)
        out = dict(recent[:max_ips])
    return out


def pin_ok(ip, pin):
    """Confere o PIN bloqueando força bruta: 10 erros por IP a cada 15 min.

    Os erros ficam no estado do banco — reiniciar o processo não zera o
    bloqueio e Fly e Render contam juntos, em vez de dobrarem as tentativas.
    """
    ok = pin_matches(pin)
    now = time.time()
    with state_tx():
        data = load()
        admin = data.setdefault('admin', {})
        fails = admin.get('pinFails') or {}
        hits = [float(t) for t in (fails.get(ip) or []) if now - float(t) < PIN_FAIL_WINDOW]
        blocked = len(hits) >= PIN_FAIL_MAX
        if not blocked:
            if ok:
                if fails.pop(ip, None) is not None:
                    admin['pinFails'] = _pin_fails_prune(fails, now)
                    save(data)
            else:
                hits.append(now)
                fails[ip] = hits
                admin['pinFails'] = _pin_fails_prune(fails, now)
                save(data)
    return ok and not blocked


def _geo_ent_json(cep, r):
    return {'ok': bool(r.get('addr')), 'cep': cep, 'addr': r.get('addr'),
            'lat': r.get('lat'), 'lon': r.get('lon'),
            'reason': r.get('reason') or ''}


def origin_coords(data):
    """Coordenadas do CEP da loja (geocoda 1 vez e guarda em originLat/Lon)."""
    st = data.get('store') or {}
    cfg = delivery_cfg(st)
    if cfg['mode'] != 'km' or not norm_cep(st.get('originCep')):
        return None
    try:
        return float(st['originLat']), float(st['originLon'])
    except (KeyError, TypeError, ValueError):
        pass
    r = resolve_cep(st.get('originCep'))
    if r.get('lat') is None:
        return None
    st['originLat'], st['originLon'] = r['lat'], r['lon']
    return r['lat'], r['lon']


def calc_fee(data, cep):
    """Regra do frete. Nunca levanta exceção: falhou → taxa fixa da loja."""
    st = data.get('store') or {}
    cfg = delivery_cfg(st)
    try:
        fixed = round(float(st.get('fee') or 0), 2)
    except (TypeError, ValueError):
        fixed = 0.0

    max_km = cfg['maxKm'] or SAFETY_MAX_KM
    out = {'ok': True, 'source': 'fixed', 'cep': '', 'addr': None,
           'lat': None, 'lon': None, 'km': None, 'fee': fixed,
           'maxKm': max_km, 'reason': ''}

    if cfg['mode'] != 'km':
        out['reason'] = 'mode_fixed'
        return out
    if not norm_cep(st.get('originCep')):
        out['reason'] = 'no_origin'
        return out

    cep = norm_cep(cep)
    if not cep:
        out['reason'] = 'no_cep'
        return out

    out['cep'] = cep
    r = resolve_cep(cep)
    out['addr'] = r.get('addr')
    out['lat'], out['lon'] = r.get('lat'), r.get('lon')
    if not r.get('addr'):
        out['reason'] = r.get('reason') or 'cep_not_found'
        return out

    origin = origin_coords(data)
    if origin is None or r.get('lat') is None:
        out['reason'] = 'geocode_failed'
        return out

    km = round(haversine_km(origin[0], origin[1], r['lat'], r['lon']) * cfg['roadFactor'], 1)
    out['km'] = km
    if max_km and km > max_km:
        out['ok'] = False
        out['source'] = 'too_far'
        out['fee'] = None
        return out

    fee = max(cfg['minFee'], cfg['base'] + km * cfg['perKm'])
    out['source'] = 'km'
    out['fee'] = round(math.ceil(fee * 2 - 1e-9) / 2.0, 2)
    return out


# ------------------------------------------------- rastreio do motoboy

def _track_all():
    """tracking.json em memória (lazy). Sempre {'version':1,'orders':{...}}."""
    global _track_mem
    with TRACK_LOCK:
        if _track_mem is None:
            try:
                with open(TRACK_PATH, encoding='utf-8') as f:
                    _track_mem = json.load(f)
            except Exception:
                _track_mem = {}
            if not isinstance(_track_mem, dict) or not isinstance(_track_mem.get('orders'), dict):
                _track_mem = {}
            _track_mem['version'] = 1
            _track_mem.setdefault('orders', {})
        return _track_mem


def _track_ent(track, num, create=False):
    orders = track.setdefault('orders', {})
    ent = orders.get(str(num))
    if ent is None and create:
        ent = {'updatedAt': 0}
        orders[str(num)] = ent
    return ent


def _track_prune(track, data):
    """Descarta pedidos inexistentes, entregas velhas e o excedente."""
    orders = track.get('orders') or {}
    alive = {str(o.get('num')) for o in data.get('orders', [])}
    now = int(time.time())
    for num in list(orders):
        ent = orders[num] or {}
        done = ent.get('deliveredAt') or 0
        if num not in alive or (done and now - int(done) > TRACK_TTL):
            orders.pop(num, None)
    if len(orders) > TRACK_KEEP:
        keep = sorted(orders.items(),
                      key=lambda kv: kv[1].get('updatedAt') or kv[1].get('startedAt') or 0)
        orders.clear()
        orders.update(keep[-TRACK_KEEP:])


def _track_save(track, data):
    """Grava tracking.json de forma atômica e poda."""
    global _track_mem
    with TRACK_LOCK:
        _track_prune(track, data)
        try:
            tmp = TRACK_PATH + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(track, f, ensure_ascii=False, separators=(',', ':'))
            os.replace(tmp, TRACK_PATH)
        except Exception:
            pass
        _track_mem = track


def _track_drop(data, num):
    """Encerra o rastreio de um pedido (entregue pelo painel)."""
    track = _track_all()
    ent = _track_ent(track, num)
    if not ent:
        return
    ent['deliveredAt'] = int(time.time())
    ent['updatedAt'] = ent['deliveredAt']
    ent.pop('courier', None)
    ent.pop('idx', None)
    _track_save(track, data)


def store_origin_any(data):
    """Coordenadas da loja pelo CEP de origem, em qualquer modo de frete."""
    st = data.get('store') or {}
    cep = norm_cep(st.get('originCep'))
    if not cep:
        return None
    try:
        return float(st['originLat']), float(st['originLon'])
    except (KeyError, TypeError, ValueError):
        pass
    r = resolve_cep(cep)
    if r.get('lat') is None:
        return None
    return float(r['lat']), float(r['lon'])


def order_dest(order):
    """Destino do pedido: coords gravadas na criação ou resolve o CEP antigo."""
    try:
        return float(order['destLat']), float(order['destLon'])
    except (KeyError, TypeError, ValueError):
        pass
    cep = norm_cep(order.get('cep'))
    if not cep:
        return None
    r = resolve_cep(cep)
    if r.get('lat') is None:
        return None
    return float(r['lat']), float(r['lon'])


def _pt(p):
    return {'lat': round(float(p[0]), 5), 'lon': round(float(p[1]), 5)} if p else None


def _route_key(a, b):
    return '%.5f,%.5f>%.5f,%.5f' % (a[0], a[1], b[0], b[1])


def osrm_route(a, b):
    """Rota de carro no OSRM público. [lat,lon] na entrada e na saída."""
    url = OSRM_URL % (a[1], a[0], b[1], b[0]) + '?overview=full&geometries=geojson'
    try:
        d = _geo_json(url)
    except Exception:
        return None
    if not isinstance(d, dict) or d.get('code') != 'Ok':
        return None
    routes = d.get('routes') or []
    if not routes or not isinstance(routes[0], dict):
        return None
    r = routes[0]
    coords = []
    for pt in ((r.get('geometry') or {}).get('coordinates') or []):
        try:
            lon, lat = float(pt[0]), float(pt[1])
        except (IndexError, KeyError, TypeError, ValueError):
            continue
        coords.append([round(lat, 5), round(lon, 5)])
    if len(coords) < 2:
        return None
    try:
        dist = int(round(float(r.get('distance') or 0)))
        dur = int(round(float(r.get('duration') or 0)))
    except (TypeError, ValueError):
        dist, dur = 0, 0
    return {'coords': coords, 'distanceM': dist, 'durationS': dur}


def ensure_route(track, num, a, b):
    """Rota em cache para origem→destino. Retorna (rota|None, mudou?)."""
    lock = _route_locks.setdefault(str(num), threading.Lock())
    with lock:
        ent = _track_ent(track, num, True)
        key = _route_key(a, b)
        route = ent.get('route')
        if route and route.get('key') == key:
            return route, False
        now = int(time.time())
        if now - int(ent.get('routeFailedAt') or 0) < ROUTE_FAIL_TTL:
            return route, False
        r = osrm_route(a, b)
        if r:
            r.update({'key': key, 'source': 'osrm', 'createdAt': now})
            ent['route'] = r
            ent.pop('routeFailedAt', None)
        else:
            ent['routeFailedAt'] = now
        ent['updatedAt'] = now
        return ent.get('route'), True


def nearest_on_route(coords, lat, lon, start=0):
    """Índice do ponto mais próximo, sem andar para trás (ruído de GPS)."""
    n = len(coords)
    if not n:
        return 0
    i0 = max(0, min(int(start or 0), n - 1))
    best_i, best_d = i0, None
    for i in range(i0, n):
        d = haversine_km(lat, lon, coords[i][0], coords[i][1])
        if best_d is None or d < best_d:
            best_i, best_d = i, d
    return best_i


def _token_eq(given, expected):
    try:
        return bool(expected) and hmac.compare_digest(str(given or ''), str(expected))
    except Exception:
        return False


def _courier_by_token(data, m):
    """Entregador pelo token permanente do link (vazio/errado → None)."""
    tok = str(m or '').strip()
    if not tok:
        return None
    for c in (data.get('couriers') or []):
        if isinstance(c, dict) and c.get('token') and _token_eq(tok, c.get('token')):
            return c
    return None


def _courier_link(c):
    return '/motoboy/?m=' + str(c.get('token') or '')


def _courier_view(c):
    """Dados do entregador para o painel — inclui o link, nunca o token solto."""
    return {'id': c.get('id'), 'name': c.get('name'),
            'phone': re.sub(r'\D', '', str(c.get('phone') or '')),
            'active': bool(c.get('active', True)),
            'addedAt': int(c.get('addedAt') or 0),
            'hasPush': bool(c.get('push_subs')),
            'link': _courier_link(c) if c.get('token') else ''}


def _courier_wa_url(c, order):
    """Link do WhatsApp com o aviso de retirada na loja (fallback do push)."""
    phone = re.sub(r'\D', '', str(c.get('phone') or ''))
    if len(phone) <= 11:
        phone = '55' + phone
    num = str(order.get('num') or '')
    text = 'Nova entrega #%s — pode vir para a loja retirar o pedido?' % num
    return 'https://wa.me/%s?text=%s' % (phone, quote(text, safe=''))


def _day_start_epoch(now=None):
    """Meia-noite de hoje no fuso da loja (epoch)."""
    now = time.time() if now is None else now
    try:
        lt = time.localtime(now)
        return int(time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1)))
    except Exception:
        return int(now) - 86400


def new_delivery_code():
    """Código de 4 dígitos que o cliente informa ao motoboy ao receber."""
    return '%04d' % secrets.randbelow(10000)


def ensure_delivery_code(o):
    """Pedido de entrega antigo (de antes do recurso) ganha código na hora."""
    if o.get('mode') != 'pickup' and not o.get('deliveryCode'):
        o['deliveryCode'] = new_delivery_code()
    return str(o.get('deliveryCode') or '')


def public_order(o, hide_code=False):
    """Pedido sem tokens — só o que o cliente e o motoboy podem ver.

    O código de entrega só aparece para o cliente (hide_code=True no painel
    do motoboy: é ele quem tem que perguntar o código, não ler na tela)."""
    out = {'num': o.get('num'), 'status': o.get('status') or 1,
           'time': o.get('time'), 'createdAt': o.get('createdAt'),
           'subtotal': o.get('subtotal'), 'discount': o.get('discount') or 0,
           'coupon': o.get('coupon') or '', 'fee': o.get('fee'),
           'total': o.get('total'), 'name': o.get('name'), 'addr': o.get('addr'),
           'pay': o.get('pay'), 'paid': bool(o.get('paid')),
           'cashReceived': o.get('cashReceived') or 0, 'change': o.get('change') or 0,
           'mode': 'pickup' if o.get('mode') == 'pickup' else 'delivery',
           'scheduled': o.get('scheduled') or '',
           'items': [{'name': x.get('name'), 'qty': x.get('qty'),
                      'unit': x.get('unit'), 'size': x.get('size'),
                      'extras': x.get('extras') or [],
                      'note': x.get('note') or ''}
                     for x in (o.get('items') or [])]}
    if (int(o.get('status') or 1) == 3 and o.get('mode') != 'pickup'
            and o.get('nearAt')):
        out['near'] = True
    if (int(o.get('status') or 1) == 3 and o.get('mode') != 'pickup'
            and o.get('arrivedAt')):
        out['arrived'] = True
    # o código só é liberado quando o entregador está a ~1 minuto (nearAt)
    # ou já avisou que chegou — antes disso o cliente nem recebe o número
    code = str(o.get('deliveryCode') or '')
    revealed = bool(o.get('nearAt') or o.get('arrivedAt'))
    if (code and not hide_code and int(o.get('status') or 1) >= 3
            and o.get('mode') != 'pickup' and revealed):
        out['deliveryCode'] = code
    pix = o.get('pix')
    if pix and not o.get('paid'):
        out['pix'] = {'copy': pix.get('copy'), 'qr': pix.get('qr')}
    return out


# ------------------------------------------------------- Mercado Pago (Pix)

MP_API = 'https://api.mercadopago.com'

PIX_EXPIRE_MIN = 30     # Pix online em aberto: some do painel depois disso

# O Access Token é de cada instalação: fica no banco (mp_cfg), nunca no
# repositório, nunca em /api/admin/all e nunca no backup. Quem vende ou aluga
# o app troca o token no painel e passa a receber na própria conta do MP.


def admin_order(o):
    """Pedido para o painel — sem o base64 do QR (pesado e não usado lá)."""
    o = dict(o)
    pix = o.get('pix')
    if isinstance(pix, dict):
        o['pix'] = {'id': pix.get('id'), 'copy': pix.get('copy')}
        if not o.get('paid') and o.get('channel') != 'pdv':
            try:
                o['pixExpiresAt'] = int(o.get('createdAt') or 0) + PIX_EXPIRE_MIN * 60
            except (TypeError, ValueError):
                pass
    return o


def mp_cfg(data):
    cfg = data.get('mp_cfg')
    return cfg if isinstance(cfg, dict) else {}


def mp_public(data):
    cfg = mp_cfg(data)
    return {'configured': bool(cfg.get('token')),
            'on': bool(cfg.get('on')) and bool(cfg.get('token')),
            'account': str(cfg.get('account') or '')[:60],
            'updatedAt': cfg.get('updatedAt')}


def _mp_call(method, path, token, body=None, key='', timeout=12):
    headers = {'Authorization': 'Bearer %s' % token,
               'User-Agent': 'bolos-app/1.0',
               'Content-Type': 'application/json',
               'Accept': 'application/json'}
    if key:
        headers['X-Idempotency-Key'] = key
    req = urllib.request.Request(
        MP_API + path, method=method, headers=headers,
        data=json.dumps(body).encode('utf-8') if body is not None else None)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8') or '{}')


def _mp_payer_email(data, num):
    """E-mail do pagador: +alias no e-mail da loja (o recibo cai no dono)."""
    mail = str((data.get('store') or {}).get('email') or '').strip().lower()
    m = re.match(r'^([a-z0-9._%+-]+)@([a-z0-9.-]+\.[a-z]{2,})$', mail)
    if m:
        return '%s+pedido%s@%s' % (m.group(1), num, m.group(2))
    return 'pedido%s@example.com' % num


# conferência de reserva: se o webhook do MP atrasar, a consulta do pedido
# também pergunta à API — no máximo uma vez a cada 8 s por pedido
_mp_check = {}
_mp_check_lock = threading.Lock()


def _mp_amount_ok(pay, order):
    """O valor aprovado tem que bater, centavo a centavo, com o total do pedido."""
    try:
        paid_cents = int(round(float(pay.get('transaction_amount')) * 100))
        want_cents = int(round(float(order.get('total') or 0) * 100))
    except (TypeError, ValueError):
        return False
    return paid_cents == want_cents


def mp_verify(data, order, force=False):
    """Marca como pago se o MP já aprovou. Retorna True quando mudou.

    force=True (usado no cancelamento) ignora o intervalo de 8 s para não
    apagar um pedido que acabou de ser pago."""
    if order.get('paid') or not order.get('pix'):
        return False
    pid = str((order.get('pix') or {}).get('id') or '')
    token = str(mp_cfg(data).get('token') or '')
    if not pid or not token:
        return False
    now = time.time()
    key = str(order.get('num'))
    with _mp_check_lock:
        last = _mp_check.get(key) or 0
        if not force and now - last < 8:
            return False
        if len(_mp_check) > 500:
            _mp_check.clear()
        _mp_check[key] = now
    try:
        pay = _mp_call('GET', '/v1/payments/%s' % quote(pid), token, timeout=6)
    except Exception:
        return False
    if str(pay.get('status')) != 'approved':
        return False
    if not _mp_amount_ok(pay, order):
        print('  aviso: Pix do pedido %s veio com valor %s (total %.2f) — não marcado'
              % (order.get('num'), pay.get('transaction_amount'), float(order.get('total') or 0)),
              flush=True)
        return False
    order['paid'] = True
    order['paidAt'] = int(time.time())
    order['paidVia'] = 'mp'
    if order.get('channel') == 'pdv':
        order['status'] = 4          # venda de balcão: o Pix é o último passo
    save(data)
    print('  Pix pago (consulta): pedido %s' % order.get('num'), flush=True)
    _push_pix_paid(data, order)
    return True


def _mp_payment_status(data, order):
    """'approved' | 'pending' | 'unknown' (sem token/id ou API fora do ar)."""
    pid = str((order.get('pix') or {}).get('id') or '')
    token = str(mp_cfg(data).get('token') or '')
    if not pid or not token:
        return 'unknown'
    try:
        pay = _mp_call('GET', '/v1/payments/%s' % quote(pid), token, timeout=6)
    except Exception:
        return 'unknown'
    return 'approved' if str(pay.get('status')) == 'approved' else 'pending'


_pix_sweep_last = 0


def pix_sweep(data, force=False):
    """Expira pedidos online com Pix aberto há mais de PIX_EXPIRE_MIN.

    Confere no Mercado Pago antes de apagar: pagamento aprovado nunca é
    cancelado e, se a API não responder (unknown), o pedido fica para a
    próxima rodada. O cancelado vai para cancelled_orders, de onde o webhook
    o devolve caso o Pix caia atrasado. Roda no máximo a cada 25 s para não
    pesar nas consultas do painel e do app."""
    global _pix_sweep_last
    now = time.time()
    if not force and now - _pix_sweep_last < 25:
        return False
    _pix_sweep_last = now
    cut = int(now) - PIX_EXPIRE_MIN * 60
    expired = []
    for o in list(data.get('orders', [])):
        if not (o.get('pix') and not o.get('paid') and o.get('channel') != 'pdv'
                and int(o.get('status') or 1) < 4):
            continue
        try:
            born = int(o.get('createdAt') or 0)
        except (TypeError, ValueError):
            born = 0
        if born and born <= cut:
            expired.append(o)
    changed = False
    for o in expired:
        st = _mp_payment_status(data, o)
        if st == 'approved':
            mp_verify(data, o, force=True)      # marca pago + push "Pix pago"
            continue
        if st != 'pending':                     # MP fora do ar: tenta depois
            continue
        prods = {p['id']: p for p in data.get('products', [])}
        for it in o.get('items') or []:
            p = prods.get(it.get('pid'))
            if p and p.get('stock') is not None:
                p['stock'] = int(p['stock']) + int(it.get('qty') or 0)
        stub = {k: o.get(k) for k in ('num', 'items', 'subtotal', 'discount', 'coupon',
                                      'fee', 'total', 'pay', 'token', 'pix', 'name',
                                      'phone', 'addr', 'cep', 'time', 'createdAt',
                                      'cashReceived', 'change')}
        stub['cancelledAt'] = int(now)
        stub['cancelReason'] = 'pix-expired'
        data['cancelled_orders'] = ([stub] + (data.get('cancelled_orders') or []))[:50]
        data['orders'] = [x for x in data['orders'] if x is not o]
        changed = True
        print('  Pedido %s expirado: Pix não pago em %d min'
              % (o.get('num'), PIX_EXPIRE_MIN), flush=True)
    if changed:
        save(data)
    return changed


def mp_pix(data, order, base_url):
    """Cria a cobrança Pix na conta do token configurado no painel."""
    cfg = mp_cfg(data)
    token = str(cfg.get('token') or '')
    if not token or not cfg.get('on'):
        return None
    body = {'transaction_amount': round(float(order.get('total') or 0), 2),
            'description': 'Pedido #%s' % order.get('num'),
            'payment_method_id': 'pix',
            'external_reference': str(order.get('num')),
            'payer': {'email': _mp_payer_email(data, order.get('num'))}}
    base = str(base_url or '').rstrip('/')
    if base.startswith('https://'):
        body['notification_url'] = base + '/api/mp/webhook'
    try:
        # chave estável por pedido: se a resposta se perder e o pedido for
        # repetido, o MP devolve a mesma cobrança em vez de criar outra
        r = _mp_call('POST', '/v1/payments', token, body,
                     key='bolos-%s' % order.get('num'))
    except Exception as e:
        print('  aviso: Mercado Pago recusou o Pix (%s)' % e, flush=True)
        return None
    tr = ((r.get('point_of_interaction') or {}).get('transaction_data') or {})
    qr = tr.get('qr_code') or ''
    if not qr:
        print('  aviso: Mercado Pago respondeu sem qr_code', flush=True)
        return None
    return {'id': str(r.get('id') or ''), 'copy': qr,
            'qr': tr.get('qr_code_base64') or '', 'url': tr.get('ticket_url') or ''}


# ----------------------------------------------------------------- push

def _gen_vapid():
    """Gera um par EC P-256; devolve DER privado e ponto público em base64url.

    O pywebpush não lê PEM: ele decodifica a string como base64url e espera
    DER (ou a chave crua de 32 bytes). Por isso guardamos DER em base64url.
    """
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
    except Exception:
        return None
    key = ec.generate_private_key(ec.SECP256R1())
    der = key.private_bytes(serialization.Encoding.DER,
                            serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption())
    priv = base64.urlsafe_b64encode(der).rstrip(b'=').decode('ascii')
    nums = key.public_key().public_numbers()
    raw = b'\x04' + nums.x.to_bytes(32, 'big') + nums.y.to_bytes(32, 'big')
    pub = base64.urlsafe_b64encode(raw).rstrip(b'=').decode('ascii')
    return {'private': priv, 'public': pub, 'createdAt': int(time.time()),
            'subject': PUSH_CONTACT, 'fmt': 'der-pkcs8'}


def _vapid_der(priv):
    """Aceita chave no formato atual (DER base64url) ou PEM antigo."""
    priv = str(priv or '').strip()
    if 'BEGIN' not in priv:
        return priv
    try:
        from cryptography.hazmat.primitives import serialization
        key = serialization.load_pem_private_key(priv.encode('ascii'), password=None)
        der = key.private_bytes(serialization.Encoding.DER,
                                serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
        return base64.urlsafe_b64encode(der).rstrip(b'=').decode('ascii')
    except Exception:
        return priv


def ensure_push_cfg(data=None):
    """Env > chaves persistidas > gera uma vez. None = push indisponível."""
    pub = os.environ.get('PUSH_VAPID_PUBLIC', '').strip()
    priv = os.environ.get('PUSH_VAPID_PRIVATE', '').strip()
    if pub and priv:
        return {'public': pub, 'private': priv, 'subject': PUSH_CONTACT}
    if isinstance(data, dict):
        cfg = data.get('push_cfg')
        if isinstance(cfg, dict) and cfg.get('public') and cfg.get('private'):
            cfg.setdefault('subject', PUSH_CONTACT)
            return cfg
    with LOCK:                       # RLock: load()/save() reentrantes
        fresh = load()
        cfg = fresh.get('push_cfg')
        if isinstance(cfg, dict) and cfg.get('public') and cfg.get('private'):
            cfg.setdefault('subject', PUSH_CONTACT)
            return cfg
        cfg = _gen_vapid()
        if not cfg:
            return None
        fresh['push_cfg'] = cfg
        save(fresh)
        return cfg


def _push_payload(num, status, pickup=False, code=''):
    num = str(num)
    if status == 12:
        title, body = 'Seu bolo chegou! 🎉', 'O entregador do pedido #%s chegou ao endereço.' % num
    elif status == 11:
        title, body = 'Seu pedido está a 1 minuto de você', 'O entregador do pedido #%s está chegando.' % num
    elif status == 10:
        title, body = 'Pedido cancelado', 'O pedido #%s foi cancelado. Fale com a loja se precisar.' % num
    elif status == 9:
        title, body = 'Pix recebido ✅', 'Pagamento do pedido #%s confirmado.' % num
    elif status == 4 and pickup:
        title, body = 'Pedido finalizado ✓', 'Seu pedido #%s foi retirado. Obrigado!' % num
    elif status == 4:
        title, body = 'Pedido entregue ✓', 'Seu pedido #%s foi entregue. Bom apetite!' % num
    elif pickup:
        title, body = 'Encomenda pronta! 🏪', 'Seu pedido #%s já pode ser retirado na loja.' % num
    else:
        title, body = 'Saiu para entrega! 🛵', 'Seu pedido #%s está a caminho.' % num
    # o código vai só no aviso de "1 minuto" (11) e no "chegou" (12)
    if code and not pickup and status in (11, 12):
        body += ' Código de entrega: %s.' % code
    return {'title': title, 'body': body, 'tag': 'order-%s' % num,
            'url': './?pedido=%s' % quote(num), 'num': num, 'status': status}


def _push_payload_admin(order):
    """Aviso de pedido novo para os aparelhos inscritos no painel."""
    num = str(order.get('num') or '')
    items = order.get('items') or []
    qty = 0
    for it in items:
        try:
            qty += int(it.get('qty') or 1)
        except (TypeError, ValueError):
            qty += 1
    try:
        total = ('R$ %.2f' % float(order.get('total') or 0)).replace('.', ',')
    except (TypeError, ValueError):
        total = 'R$ 0,00'
    who = (str(order.get('name') or '').strip() or 'Cliente').split(' ')[0]
    extra = []
    if order.get('mode') == 'pickup':
        extra.append('🏪 retirada')
    sc = str(order.get('scheduled') or '')
    if sc:
        extra.append('📅 %s/%s %s' % (sc[8:10], sc[5:7], sc[11:16]))
    suffix = (' · ' + ' · '.join(extra)) if extra else ''
    pix_open = bool(order.get('pix')) and not order.get('paid') and order.get('channel') != 'pdv'
    return {'title': ('⏳ Pix pendente #%s' if pix_open else 'Novo pedido #%s 🧾') % num,
            'body': '%s · %d item(ns) · %s%s' % (who, qty, total, suffix),
            'tag': 'admin-order-%s' % num,
            'url': '/painel/?aba=pedidos',
            'num': num, 'panel': True}


def _push_pix_admin(data, order):
    """Aviso no painel: dinheiro entrou."""
    if _webpush is None:
        return
    subs = [dict(s) for s in (data.get('admin_push_subs') or []) if s.get('endpoint')]
    if not subs:
        return
    num = str(order.get('num') or '')
    try:
        total = ('R$ %.2f' % float(order.get('total') or 0)).replace('.', ',')
    except (TypeError, ValueError):
        total = 'R$ 0,00'
    payload = json.dumps({'title': 'Pix pago ✅ Pedido #%s' % num,
                          'body': 'Pagamento de %s confirmado.' % total,
                          'tag': 'admin-order-%s' % num,
                          'url': '/painel/?aba=pedidos',
                          'num': num, 'panel': True}, ensure_ascii=False)
    threading.Thread(target=_push_send_admin, daemon=True,
                     args=(payload, subs)).start()


def _push_pix_paid(data, order):
    """Cliente e painel avisados na hora em que o Pix cai."""
    try:
        _push_notify(data, order, 9)
        _push_pix_admin(data, order)
    except Exception as e:
        print('  aviso: push do Pix falhou (%s)' % str(e)[:120], flush=True)


def _broadcast_payload(title, body, url):
    return {'title': title, 'body': body, 'url': url or './',
            'tag': 'promo-%d' % int(time.time()), 'promo': True}


def _all_app_subs(data):
    """Todos os aparelhos de clientes: inscrições globais + as feitas por pedido.

    Muitos clientes ativaram os avisos antes de existir o cadastro global;
    unir as duas fontes evita pedir que eles ativem de novo.
    """
    seen = {}
    for s in (data.get('broadcast_subs') or []):
        if s.get('endpoint'):
            seen[s['endpoint']] = s
    for o in (data.get('orders') or []):
        for s in (o.get('push_subs') or []):
            if s.get('endpoint'):
                seen.setdefault(s['endpoint'], s)
    return list(seen.values())


def _push_broadcast(title, body, url, subs):
    if _webpush is None:
        return
    cfg = ensure_push_cfg()
    if not cfg:
        return
    payload = json.dumps(_broadcast_payload(title, body, url), ensure_ascii=False)
    priv = _vapid_der(cfg.get('private'))
    gone = []
    sent = 0
    for s in subs:
        info = {'endpoint': s.get('endpoint'), 'keys': s.get('keys') or {}}
        try:
            _webpush(subscription_info=info, data=payload,
                     vapid_private_key=priv,
                     vapid_claims={'sub': cfg.get('subject') or PUSH_CONTACT},
                     ttl=PUSH_TTL, timeout=10,
                     headers={'Urgency': 'normal'})
            sent += 1
        except _WebPushException as e:
            code = getattr(getattr(e, 'response', None), 'status_code', None)
            if code in (404, 410):
                gone.append(info['endpoint'])
            else:
                print('broadcast: erro %s %s' % (code or '?', str(e)[:200]), flush=True)
        except Exception as e:
            print('broadcast: falhou (%s)' % (str(e)[:200]), flush=True)
    print('broadcast: %d/%d enviado(s)' % (sent, len(subs)), flush=True)
    gone_set = set(gone)
    with LOCK:
        fresh = load()
        changed = False
        kept = [s for s in (fresh.get('broadcast_subs') or [])
                if s.get('endpoint') not in gone_set]
        if len(kept) != len(fresh.get('broadcast_subs') or []):
            fresh['broadcast_subs'] = kept
            changed = True
        for o in (fresh.get('orders') or []):
            subs_now = o.get('push_subs') or []
            sub_kept = [s for s in subs_now if s.get('endpoint') not in gone_set]
            if len(sub_kept) != len(subs_now):
                o['push_subs'] = sub_kept
                changed = True
        if changed:
            save(fresh)


def _push_notify_admin(data, order):
    """Push imediato para os aparelhos do painel; nunca atrasa a resposta."""
    if _webpush is None:
        return
    subs = [dict(s) for s in (data.get('admin_push_subs') or []) if s.get('endpoint')]
    if not subs:
        return
    payload = json.dumps(_push_payload_admin(order), ensure_ascii=False)
    threading.Thread(target=_push_send_admin, daemon=True,
                     args=(payload, subs)).start()


_ADMIN_PUSH_MAX = 10            # aparelhos do painel inscritos


def _push_send_admin(payload, subs):
    if _webpush is None:
        return
    cfg = ensure_push_cfg()
    if not cfg:
        return
    priv = _vapid_der(cfg.get('private'))
    gone = []
    sent = 0
    for s in subs:
        info = {'endpoint': s.get('endpoint'), 'keys': s.get('keys') or {}}
        try:
            _webpush(subscription_info=info, data=payload,
                     vapid_private_key=priv,
                     vapid_claims={'sub': cfg.get('subject') or PUSH_CONTACT},
                     ttl=PUSH_TTL, timeout=10,
                     headers={'Urgency': 'high'})
            sent += 1
        except _WebPushException as e:
            code = getattr(getattr(e, 'response', None), 'status_code', None)
            if code in (404, 410):
                gone.append(info['endpoint'])
            else:
                print('push painel: erro %s %s' % (code or '?', str(e)[:200]), flush=True)
        except Exception as e:
            print('push painel: falhou (%s)' % (str(e)[:200]), flush=True)
    if sent:
        print('push painel: %d aviso(s) enviado(s)' % sent, flush=True)
    if not gone:
        return
    with LOCK:
        fresh = load()
        subs_now = fresh.get('admin_push_subs') or []
        gone_set = set(gone)
        kept = [s for s in subs_now if s.get('endpoint') not in gone_set]
        if len(kept) != len(subs_now):
            fresh['admin_push_subs'] = kept
            save(fresh)


_COURIER_PUSH_MAX = 3           # aparelhos por entregador


def _brl(v):
    try:
        return 'R$ ' + ('%.2f' % float(v or 0)).replace('.', ',')
    except (TypeError, ValueError):
        return 'R$ 0,00'


def _push_payload_call(order, courier):
    """Aviso do motoboy já com endereço e valor — ele sai da loja sabendo
    para onde vai e quanto receber, sem precisar abrir o app primeiro."""
    num = str(order.get('num') or '')
    addr = ' '.join(str(order.get('addr') or '').split())
    if len(addr) > 90:
        addr = addr[:87].rstrip() + '…'
    pay = str(order.get('pay') or '')
    if order.get('paid'):
        pay_txt = _brl(order.get('total')) + ' já pago'
    elif pay == 'cash' and float(order.get('change') or 0) > 0:
        pay_txt = (_brl(order.get('total')) + ' a receber · troco p/ '
                   + _brl(order.get('cashReceived')))
    else:
        pay_txt = _brl(order.get('total')) + ' a receber'
    parts = []
    when = str(order.get('scheduled') or '').strip()
    if len(when) >= 16 and when[4] == '-' and when[7] == '-':
        parts.append('⏰ %s/%s %s' % (when[8:10], when[5:7], when[11:16]))
    if addr:
        parts.append(addr)
    parts.append(pay_txt)
    return {'type': 'call',
            'title': 'Nova entrega #%s 🛵' % num,
            'body': ' · '.join(parts),
            'tag': 'call-%s' % num, 'num': num,
            'calls': int(order.get('courierCalls') or 0),
            'calledAt': int(order.get('courierAt') or 0),
            'url': '/motoboy/?o=%s&m=%s' % (quote(num, safe=''),
                                            quote(str(courier.get('token') or ''), safe=''))}


def _push_notify_courier(data, courier, order):
    """Avisa o entregador chamado. Devolve quantas inscrições foram enfileiradas."""
    if _webpush is None:
        return 0
    subs = [dict(s) for s in (courier.get('push_subs') or []) if s.get('endpoint')]
    if not subs:
        return 0
    payload = json.dumps(_push_payload_call(order, courier), ensure_ascii=False)
    threading.Thread(target=_push_send_courier, daemon=True,
                     args=(payload, subs, str(courier.get('id') or ''))).start()
    return len(subs)


def _push_send_courier(payload, subs, cid):
    if _webpush is None:
        return
    cfg = ensure_push_cfg()
    if not cfg:
        return
    priv = _vapid_der(cfg.get('private'))
    gone = []
    sent = 0
    for s in subs:
        info = {'endpoint': s.get('endpoint'), 'keys': s.get('keys') or {}}
        try:
            _webpush(subscription_info=info, data=payload,
                     vapid_private_key=priv,
                     vapid_claims={'sub': cfg.get('subject') or PUSH_CONTACT},
                     ttl=PUSH_TTL, timeout=10,
                     headers={'Urgency': 'high'})
            sent += 1
        except _WebPushException as e:
            code = getattr(getattr(e, 'response', None), 'status_code', None)
            if code in (404, 410):
                gone.append(info['endpoint'])
            else:
                print('push entregador: erro %s %s' % (code or '?', str(e)[:200]), flush=True)
        except Exception as e:
            print('push entregador: falhou (%s)' % (str(e)[:200]), flush=True)
    if sent:
        print('push entregador: %d aviso(s) enviado(s)' % sent, flush=True)
    if not gone:
        return
    with LOCK:
        fresh = load()
        gone_set = set(gone)
        for c in (fresh.get('couriers') or []):
            if not isinstance(c, dict) or c.get('id') != cid:
                continue
            subs_now = c.get('push_subs') or []
            kept = [s for s in subs_now if s.get('endpoint') not in gone_set]
            if len(kept) != len(subs_now):
                c['push_subs'] = kept
                save(fresh)
            break


def _push_notify(data, order, status):
    """Agenda o envio em thread daemon; nunca atrasa nem derruba a resposta."""
    if status not in (3, 4, 9, 10, 11, 12) or _webpush is None:
        return
    subs = [dict(s) for s in (order.get('push_subs') or []) if s.get('endpoint')]
    if not subs or not order.get('num'):
        return
    threading.Thread(target=_push_send, daemon=True,
                     args=(str(order.get('num')), status, subs,
                           order.get('mode') == 'pickup',
                           str(order.get('deliveryCode') or ''))).start()


# ----------------------------------------------------------------- whatsapp
# Aviso pelo WhatsApp do cliente via ponte bolos-wa (Baileys, número da loja).
# Sem WA_SERVICE_URL/WA_TOKEN nada acontece — o app segue funcionando igual.

def _wa_texts(order, status, thanks=True):
    """Textos do aviso (um por mensagem). Status 4 manda o agradecimento se `thanks`."""
    first = str(order.get('name') or '').strip().split(' ')[0]
    num = str(order.get('num') or '')
    pickup = order.get('mode') == 'pickup'
    hi = 'Olá' + (' ' + first if first else '') + '! '
    if status == 3:
        tail = ' está pronto para retirada' if pickup else ' saiu para entrega, já está a caminho.'
        # o código de entrega não vai aqui: sai junto com o aviso de "1 minuto"
        return [hi + 'Seu pedido #' + num + tail]
    if status == 4:
        tail = ' foi retirado. Obrigado!' if pickup else ' foi entregue. Bom apetite!'
        out = [hi + 'Seu pedido #' + num + tail]
        if thanks:
            out.append('Muito obrigado pela preferência' + (', ' + first if first else '') + '! Volte sempre.')
        return out
    if status == 10:
        return [hi + 'Seu pedido #' + num + ' foi cancelado. Fale com a loja se precisar.']
    return []


def _wa_notify(order, status, thanks=True):
    """Posta os avisos para a ponte em thread daemon; falha só vira log."""
    if not WA_URL or not WA_TOKEN or status not in WA_STATUSES:
        return
    if not _wa_settings().get('notify'):   # avisos desligados no painel
        return
    phone = str(order.get('phone') or '').replace(' ', '')
    texts = _wa_texts(order, status, thanks)
    if not phone or not texts or not order.get('num'):
        return

    def run():
        for i, text in enumerate(texts):
            # chave de dedupe da ponte é "num:status" — a 2ª mensagem usa "4b"
            payload = {'phone': phone, 'text': text, 'num': str(order.get('num')),
                       'status': status if i == 0 else str(status) + 'b'}
            req = urllib.request.Request(
                WA_URL + '/send', data=json.dumps(payload).encode('utf-8'),
                headers={'Content-Type': 'application/json', 'X-Wa-Token': WA_TOKEN})
            try:
                urllib.request.urlopen(req, timeout=10).read()
            except Exception as e:      # ponte fora do ar não afeta o pedido
                print('  wa: aviso do pedido %s não saiu: %s' % (payload['num'], e), flush=True)
            time.sleep(1.5)             # pequena pausa entre as duas mensagens

    threading.Thread(target=run, daemon=True).start()


def _wa_near(order, data=None):
    """Aviso único 'a 1 minuto'. Dedupe da ponte = '<num>:near'."""
    if not WA_URL or not WA_TOKEN:
        return
    if not _wa_settings(data if data is not None else load()).get('notify'):
        return
    phone = str(order.get('phone') or '').replace(' ', '')
    num = str(order.get('num') or '')
    if not phone or not num:
        return
    first = str(order.get('name') or '').strip().split(' ')[0]
    text = ('Olá' + (' ' + first if first else '') + '! Seu pedido #' + num
            + ' está a 1 minuto de você. Já está chegando!')
    code = str(order.get('deliveryCode') or '')
    if code:
        text += ' Código de entrega: ' + code + '.'

    def run():
        status, _ = _wa_http('POST', '/send', {'phone': phone, 'text': text,
                                               'num': num, 'status': 'near'})
        if status != 200:
            print('  wa: aviso near do pedido %s não saiu (%s)'
                  % (num, status or 'sem resposta'), flush=True)

    threading.Thread(target=run, daemon=True).start()


def _wa_arrived(order, data=None):
    """Aviso único 'o bolo chegou'. Dedupe da ponte = '<num>:arrived'."""
    if not WA_URL or not WA_TOKEN:
        return
    if not _wa_settings(data if data is not None else load()).get('notify'):
        return
    phone = str(order.get('phone') or '').replace(' ', '')
    num = str(order.get('num') or '')
    if not phone or not num:
        return
    first = str(order.get('name') or '').strip().split(' ')[0]
    text = ('Olá' + (' ' + first if first else '') + '! Seu bolo do pedido #'
            + num + ' chegou! O entregador está no local, pode receber. 🎉')
    code = str(order.get('deliveryCode') or '')
    if code:
        text += ' Código de entrega: ' + code + '.'

    def run():
        status, _ = _wa_http('POST', '/send', {'phone': phone, 'text': text,
                                               'num': num, 'status': 'arrived'})
        if status != 200:
            print('  wa: aviso arrived do pedido %s não saiu (%s)'
                  % (num, status or 'sem resposta'), flush=True)

    threading.Thread(target=run, daemon=True).start()


# ------------------------------- chat do motoboy ↔ cliente (via WhatsApp)

def _phone_digits(s):
    return re.sub(r'\D', '', str(s or ''))


def _phone_same(order_phone, phone):
    """Compara telefones; aceita com/sem prefixo 55 e com/sem o 9º dígito.

    O WhatsApp às vezes devolve o celular brasileiro sem o 9 (55 81 8580-1463
    em vez de 55 81 98580-1463); é a mesma linha e o pedido tem que ser achado.
    """
    a, b = _phone_digits(order_phone), _phone_digits(phone)
    if len(a) < 8 or len(b) < 8:
        return False
    if a == b:
        return True
    aa = a[2:] if a.startswith('55') and len(a) > 10 else a
    bb = b[2:] if b.startswith('55') and len(b) > 10 else b
    if aa == bb:
        return True
    # mesmo DDD, mesmo final, diferindo só pelo 9º dígito
    if len(aa) >= 10 and len(aa) == len(bb) + 1 and aa[2] == '9' and aa[:2] == bb[:2] and aa[3:] == bb[2:]:
        return True
    if len(bb) >= 10 and len(bb) == len(aa) + 1 and bb[2] == '9' and bb[:2] == aa[:2] and bb[3:] == aa[2:]:
        return True
    return False


def _active_delivery(data, phone):
    """Pedido de entrega em andamento (status 3) deste telefone, o mais novo."""
    ph = _phone_digits(phone)
    if len(ph) < 8:
        return None
    now = int(time.time())
    orders = data.get('orders') or []
    for o in reversed(orders):
        if int(o.get('status') or 1) != 3 or o.get('mode') == 'pickup':
            continue
        if not _phone_same(o.get('phone'), ph):
            continue
        d_at = int(o.get('deliveryAt') or 0)
        if d_at and now - d_at > 12 * 3600:
            continue
        return o
    # últimos 8 dígitos só quando há um único candidato na entrega
    cands = [o for o in reversed(orders)
             if int(o.get('status') or 1) == 3 and o.get('mode') != 'pickup'
             and _phone_digits(o.get('phone'))[-8:] == ph[-8:]]
    return cands[0] if len(cands) == 1 else None


def _chat_append(num, entry, dedupe=None):
    """Acrescenta uma bolha relendo o banco (é o que mais se aproxima de
    uma escrita segura no blob compartilhado). Devolve o pedido ou None."""
    try:
        with state_tx(timeout=5):
            fresh = load()
            o = next((x for x in (fresh.get('orders') or [])
                      if str(x.get('num')) == str(num)), None)
            if not o or int(o.get('status') or 1) != 3:
                return None
            chat = o.get('chat')
            if not isinstance(chat, list):
                chat = []
            if dedupe and any(str(c.get('mid') or '') == str(dedupe) for c in chat):
                return o
            chat.append(entry)
            if len(chat) > 150:
                del chat[:-150]
            o['chat'] = chat
            save(fresh)
            return o
    except TimeoutError:
        return None


# ------------------------------------------------- aviso "a 1 minuto"
# Uma thread varre as entregas ativas e, quando o motoboy está a ~1 min do
# destino, avisa uma única vez: push + WhatsApp e a marca `nearAt` no pedido
# (o app do cliente vê `near` no poll e mostra o popup).

def _near_remaining(ent, courier, dest):
    """Segundos e metros restantes até o destino; None se não dá para estimar."""
    route = ent.get('route') or {}
    coords = route.get('coords') or []
    dist = int(route.get('distanceM') or 0)
    n = len(coords) - 1
    if n > 0 and dist > 0:
        idx = max(0, min(int(ent.get('idx') or 0), n))
        prog = idx / float(n)
        rem_m = dist * (1.0 - prog)
        dur = int(route.get('durationS') or 0)
        rem_s = (dur * (1.0 - prog) if dur > 0
                 else rem_m / (NEAR_FALLBACK_KMH * 1000.0 / 3600.0))
        return rem_m, rem_s
    try:
        d_km = haversine_km(float(courier['lat']), float(courier['lon']),
                            float(dest[0]), float(dest[1]))
    except (KeyError, TypeError, ValueError):
        return None
    rem_m = d_km * 1000.0 * NEAR_ROAD_FACTOR
    try:
        spd = float(courier.get('speed') or 0)   # km/h (o motoboy envia assim)
    except (TypeError, ValueError):
        spd = 0
    if spd < 5 or spd > 80:
        spd = NEAR_FALLBACK_KMH
    return rem_m, rem_m / (spd * 1000.0 / 3600.0)


def _near_fire(num):
    """Grava a marca (uma vez) e dispara WhatsApp + push; o app vê no poll."""
    fresh = load()                      # relê para reduzir janela de sobrescrita
    o = next((x for x in (fresh.get('orders') or [])
              if str(x.get('num')) == str(num)), None)
    if (not o or int(o.get('status') or 1) != 3
            or o.get('mode') == 'pickup' or o.get('nearAt')):
        return
    now = int(time.time())
    o['nearAt'] = now
    save(fresh)
    track = _track_all()
    ent = _track_ent(track, num, True)
    ent['nearAt'] = now
    _track_save(track, fresh)
    print('  near: pedido %s a 1 minuto (avisando o cliente)' % num, flush=True)
    _push_notify(fresh, o, 11)
    _wa_near(o, fresh)
    with _near_lock:
        _near_acts.pop(str(num), None)
        _near_cand.pop(str(num), None)


def _near_scan():
    with _near_lock:
        if not _near_acts:
            return                      # nenhuma entrega ativa: não toca no banco
    data = load()
    track = _track_all()
    now = int(time.time())
    keep = set()
    for o in data.get('orders') or []:
        num = str(o.get('num'))
        if int(o.get('status') or 1) != 3 or o.get('mode') == 'pickup':
            continue
        keep.add(num)
        if o.get('nearAt'):
            continue
        ent = _track_ent(track, num)
        if not ent:
            continue
        c = ent.get('courier')
        if (not isinstance(c, dict)
                or now - int(c.get('updatedAt') or 0) > NEAR_STALE_S):
            _near_cand.pop(num, None)
            continue
        dest = order_dest(o)
        if not dest:
            continue
        rem = _near_remaining(ent, c, dest)
        if not rem:
            _near_cand.pop(num, None)
            continue
        rem_m, rem_s = rem
        if rem_s <= NEAR_TRIGGER_S or rem_m <= NEAR_TRIGGER_M:
            first = _near_cand.get(num)
            if first is None:
                with _near_lock:
                    _near_cand[num] = now
                continue                # 1ª varredura: só marca o candidato
            if now - first >= NEAR_DEBOUNCE_S:
                _near_fire(num)
        else:
            _near_cand.pop(num, None)
    with _near_lock:
        for num in list(_near_acts):
            if num not in keep or now - _near_acts[num] > 300:
                _near_acts.pop(num, None)
        for num in list(_near_cand):
            if num not in keep:
                _near_cand.pop(num, None)


def _near_watcher():
    while True:
        try:
            _near_scan()
        except Exception as e:
            print('  near: falha na varredura: %s' % e, flush=True)
        time.sleep(NEAR_INTERVAL)


def _wa_http(method, path, body=None, timeout=10):
    """Chama a ponte bolos-wa com o token; devolve (status, bytes)."""
    data = json.dumps(body).encode('utf-8') if body is not None else None
    req = urllib.request.Request(
        WA_URL + path, data=data, method=method,
        headers={'Content-Type': 'application/json', 'X-Wa-Token': WA_TOKEN})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception as e:
        return 0, json.dumps({'error': str(e)}).encode('utf-8')


def _wa_status():
    """Estado da ponte como dicionário; 'configured' diz se há URL/token."""
    if not WA_URL or not WA_TOKEN:
        return {'configured': False, 'connected': False}
    code, raw = _wa_http('GET', '/status', timeout=8)
    try:
        st = json.loads(raw.decode('utf-8'))
    except Exception:
        st = {'error': 'ponte não respondeu'}
    st['configured'] = True
    if code != 200:
        st['connected'] = False
        st.setdefault('error', 'erro %s' % code)
    return st


WA_WELCOME_DEFAULT = ('Olá{nome}! 👋 Aqui é a {loja}.\n'
                      'Faça seu pedido pelo nosso site: {link}')

# vozes neurais do edge-tts (grátis) disponíveis para a IA responder por áudio
WA_VOICES = {
    'pt-BR-FranciscaNeural': 'Francisca — feminina, calorosa',
    'pt-BR-ThalitaMultilingualNeural': 'Thalita — feminina, mais natural',
    'pt-BR-AntonioNeural': 'Antônio — masculina',
}
WA_VOICE_DEFAULT = 'pt-BR-FranciscaNeural'


def _wa_voice_name(raw):
    v = str(raw or '').strip()
    return v if v in WA_VOICES else WA_VOICE_DEFAULT


def _wa_settings(data=None):
    """Ajustes do WhatsApp definidos no painel (padrões quando ainda não há)."""
    d = data if data is not None else load()
    wa = d.get('wa') or {}
    store = d.get('store') or {}
    text = str(wa.get('welcomeText') or WA_WELCOME_DEFAULT)
    text = text.replace('{loja}', str(store.get('name') or 'nossa loja'))
    return {
        'notify': wa.get('notify', True) is not False,
        'typing': wa.get('typing', True) is not False,
        'welcome': wa.get('welcome', True) is not False,
        'welcomeText': text,
        'welcomeLink': str(wa.get('welcomeLink') or ''),
        'aiEnabled': wa.get('aiEnabled', True) is not False,
        'aiPersona': str(wa.get('aiPersona') or '')[:2000],
        'aiName': str(wa.get('aiName') or '')[:40],
        'aiOrders': wa.get('aiOrders', True) is not False,
        'aiVoice': wa.get('aiVoice', False) is not False,
        'aiVoiceAlways': wa.get('aiVoiceAlways', False) is not False,
        'aiVoiceName': _wa_voice_name(wa.get('aiVoiceName')),
        'voiceOptions': WA_VOICES,
    }


def _wa_push_cfg():
    """Manda os ajustes para a ponte (ela aplica na hora e guarda no disco)."""
    if not WA_URL or not WA_TOKEN:
        return False
    d = load()
    s = _wa_settings(d)
    # quem já comprou não precisa de boas-vindas — vai junto a lista de telefones
    known = []
    for o in d.get('orders') or []:
        ph = re.sub(r'\D', '', str(o.get('phone') or ''))
        if ph:
            known.append(ph)
    code, _raw = _wa_http('POST', '/config', {
        'typing': s['typing'],
        'welcome': {'enabled': s['welcome'], 'text': s['welcomeText'],
                    'link': s['welcomeLink']},
        'ai': {'enabled': s['aiEnabled'], 'persona': s['aiPersona'],
               'name': s['aiName'], 'orders': s['aiOrders'],
               'voice': s['aiVoice'], 'voiceAlways': s['aiVoiceAlways'],
               'voiceName': s['aiVoiceName']},
        'known': known[-500:]}, timeout=10)
    return code == 200


def _wa_sync_cfg():
    """Na subida, tenta avisar a ponte algumas vezes (ela pode estar reiniciando)."""
    for _ in range(6):
        try:
            if _wa_push_cfg():
                print('  wa: ajustes sincronizados com a ponte', flush=True)
                return
        except Exception as e:
            print('  wa: falha ao sincronizar ajustes: %s' % e, flush=True)
        time.sleep(15)


def _push_send(num, status, subs, pickup=False, code=''):
    if _webpush is None:
        return
    cfg = ensure_push_cfg()
    if not cfg:
        return
    payload = json.dumps(_push_payload(num, status, pickup, code), ensure_ascii=False)
    priv = _vapid_der(cfg.get('private'))
    gone = []
    sent = 0
    for s in subs:
        info = {'endpoint': s.get('endpoint'), 'keys': s.get('keys') or {}}
        try:
            _webpush(subscription_info=info, data=payload,
                     vapid_private_key=priv,
                     vapid_claims={'sub': cfg.get('subject') or PUSH_CONTACT},
                     ttl=PUSH_TTL, timeout=10,
                     headers={'Urgency': 'high'})
            sent += 1
        except _WebPushException as e:
            code = getattr(getattr(e, 'response', None), 'status_code', None)
            if code in (404, 410):
                gone.append(info['endpoint'])
            else:
                print('push %s: erro %s %s' % (num, code or '?', str(e)[:200]),
                      flush=True)
        except Exception as e:
            print('push %s: falhou (%s)' % (num, str(e)[:200]), flush=True)
    if sent:
        print('push %s: %d aviso(s) enviado(s)' % (num, sent), flush=True)
    if gone:
        _push_prune(num, gone)


def _push_prune(num, endpoints):
    """Remove inscrições que o serviço de push disse que não existem mais."""
    gone = set(endpoints)
    with LOCK:
        data = load()
        for o in data.get('orders', []):
            if str(o.get('num')) == str(num):
                subs = o.get('push_subs') or []
                kept = [s for s in subs if s.get('endpoint') not in gone]
                if len(kept) != len(subs):
                    o['push_subs'] = kept
                    save(data)
                break


def _clean_sub(b):
    """Valida e enxuga a inscrição enviada pelo navegador."""
    if not isinstance(b, dict):
        return None
    ep = str(b.get('endpoint') or '').strip()
    keys = b.get('keys') if isinstance(b.get('keys'), dict) else {}
    p256 = str(keys.get('p256dh') or '').strip()
    auth = str(keys.get('auth') or '').strip()
    if not ep.startswith('https://') or not p256 or not auth:
        return None
    if len(ep) > 1500 or len(p256) > 200 or len(auth) > 100:
        return None
    sub = {'endpoint': ep, 'keys': {'p256dh': p256, 'auth': auth}}
    exp = b.get('expirationTime')
    if isinstance(exp, (int, float)):
        sub['expirationTime'] = int(exp)
    return sub


def slug(text):
    s = re.sub(r'[^a-z0-9]+', '-', (text or '').lower()).strip('-')
    return s[:32] or 'item'


# ----------------------------------------------------------------- ícones

def make_icons(src, accent='#2B2118'):
    """Regenera os ícones do PWA a partir do logo enviado."""
    if Image is None:
        return False
    try:
        im = Image.open(src).convert('RGBA')
    except Exception:
        return False

    w, h = im.size
    side = min(w, h)
    im = im.crop(((w - side) // 2, (h - side) // 2, (w - side) // 2 + side, (h - side) // 2 + side))

    os.makedirs(ICON_DIR, exist_ok=True)

    def build(size, radius_ratio, bg, inset, path, alpha=True):
        mode = 'RGBA' if alpha else 'RGB'
        base = Image.new(mode, (size, size), bg if not alpha else (0, 0, 0, 0))
        if alpha:
            layer = Image.new('RGBA', (size, size), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            d.rounded_rectangle([0, 0, size - 1, size - 1],
                                radius=int(size * radius_ratio), fill=bg)
            base = layer
        inner = max(1, int(size * inset))
        icon = im.resize((inner, inner), Image.LANCZOS)
        base.alpha_composite(icon, ((size - inner) // 2, (size - inner) // 2)) if alpha else base.paste(icon, ((size - inner) // 2, (size - inner) // 2), icon)
        base.save(path)

    try:
        build(192, .22, '#FDF6EF', .78, os.path.join(ICON_DIR, 'icon-192.png'))
        build(512, .22, '#FDF6EF', .78, os.path.join(ICON_DIR, 'icon-512.png'))
        build(512, .00, accent, .66, os.path.join(ICON_DIR, 'maskable-512.png'))
        build(180, .00, '#FDF6EF', .76, os.path.join(ICON_DIR, 'apple-touch-icon.png'))
        return True
    except Exception:
        return False


# ----------------------------------------------------------------- http

class Handler(BaseHTTPRequestHandler):
    server_version = 'DeliciasDoAleff/1.0'
    protocol_version = 'HTTP/1.1'

    # headers que entram em TODA resposta (HTML, API, imagens)
    SEC_HEADERS = (
        ('X-Content-Type-Options', 'nosniff'),
        ('X-Frame-Options', 'DENY'),
        ('Referrer-Policy', 'same-origin'),
        ('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()'),
        ('Strict-Transport-Security', 'max-age=31536000; includeSubDomains'),
        ('Content-Security-Policy',
         "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' "
         "https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
         "img-src 'self' data: blob: https://*.tile.openstreetmap.org; "
         "media-src 'self'; connect-src 'self'; "
         "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"),
    )

    def end_headers(self):
        for k, v in self.SEC_HEADERS:
            self.send_header(k, v)
        super().end_headers()

    # ---------- helpers ----------

    def log_message(self, fmt, *args):
        try:
            line = fmt % args
        except Exception:
            line = fmt
        line = re.sub(r'([?&]t=)[^&\s"]+', r'\1***', line)   # token não vai para o log
        # API e painel sempre no log (ajuda a diagnosticar login); resto só com SC_VERBOSE
        if os.environ.get('SC_VERBOSE') or '/api/' in line or 'painel' in line:
            print('%s - %s' % (self.address_string(), line), flush=True)

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _err(self, code, msg):
        self._json({'error': msg}, code)

    def _ip(self):
        """IP real do cliente atrás dos proxies do Fly/Render.

        O Fly manda Fly-Client-IP (o proxy sobrescreve o que o cliente
        mandar). Nos outros hosts, a última entrada do X-Forwarded-For é a
        que o proxy acrescentou — as anteriores podem ter sido inventadas
        pelo cliente. Sem proxy (teste local), fica o IP da conexão."""
        for head in ('Fly-Client-IP', 'X-Forwarded-For'):
            raw = str(self.headers.get(head) or '').strip()
            for part in reversed(raw.split(',')):
                try:
                    return str(ipaddress.ip_address(part.strip()))
                except ValueError:
                    continue
        return self.client_address[0]

    def _need_auth(self):
        # pin_ok conta os erros por IP: o painel inteiro fica bloqueado
        # depois de 10 PINs errados em 15 minutos (não só o /api/auth)
        if not pin_ok(self._ip(), self.headers.get('X-Pin', '')):
            self._err(401, 'PIN incorreto')
            return False
        return True

    def _body(self):
        try:
            n = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            return {}
        if n <= 0 or n > MAX_BODY:
            return {}
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:
            return {}

    def _change_pin(self, b):
        cur = str(b.get('current') or '')
        new = str(b.get('new') or '').strip()
        if not pin_matches(cur):
            return self._err(403, 'PIN atual incorreto')
        if not 4 <= len(new) <= 32 or re.search(r'\s', new):
            return self._err(400, 'o novo PIN precisa ter de 4 a 32 caracteres, sem espaços')
        set_pin(new)
        return self._json({'ok': True})

    def _forgot_pin(self, b):
        ip = self._ip()
        if not rate_ok('forgot:%s' % ip, 3, 3600):
            return self._err(429, 'muitas tentativas, aguarde uma hora')
        email = str(b.get('email') or '').strip().lower()[:120]
        data = load()
        target = str((data.get('store') or {}).get('email') or '').strip().lower()
        if not target:
            return self._err(409, 'nenhum e-mail de recuperação cadastrado no painel')
        if not smtp_ready():
            return self._err(503, 'envio de e-mail não configurado no servidor')
        if not email or email != target:
            # resposta genérica: não revela qual e-mail está cadastrado
            return self._json({'ok': True})
        store_name = str((data.get('store') or {}).get('name') or 'sua loja')
        # PIN temporário: quem abrir o e-mail entra com ele e já troca por um
        # PIN novo. O PIN antigo deixa de valer — o e-mail nunca é um "cofre"
        # com a senha permanente do painel.
        tmp_pin = '%06d' % secrets.randbelow(1000000)
        try:
            send_mail(target,
                      'PIN novo do painel — %s' % store_name,
                      'Olá!\n\nSeu PIN temporário para entrar no painel de %s é: %s\n\n'
                      'Entre no painel e troque por um PIN só seu '
                      '(aba Loja → Segurança).\n\n'
                      'Se não foi você quem pediu, troque o PIN agora: o anterior '
                      'deixou de valer.\n' % (store_name, tmp_pin))
        except Exception as e:
            print('  aviso: falha ao enviar o PIN por e-mail (%s)' % e, flush=True)
            return self._err(502, 'não consegui enviar o e-mail agora; tente mais tarde')
        set_pin(tmp_pin)   # só troca depois que o e-mail saiu
        return self._json({'ok': True})

    def _base_url(self):
        """URL pública desta instalação (para o webhook do Mercado Pago)."""
        env = os.environ.get('SC_BASE_URL', '').strip()
        if env:
            return env.rstrip('/')
        host = str(self.headers.get('Host') or 'localhost:%d' % PORT)
        proto = (self.headers.get('X-Forwarded-Proto') or '').strip().lower()
        if proto not in ('http', 'https'):
            local = re.match(r'^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)', host)
            proto = 'http' if local else 'https'
        return '%s://%s' % (proto, host)

    def _save_mp(self, b):
        """Configuração do Pix do Mercado Pago — de cada dono do app."""
        data = load()
        old = mp_cfg(data)
        if b.get('clear'):
            data.pop('mp_cfg', None)
            save(data)
            return self._json({'ok': True, 'mp': mp_public(data)})

        token = re.sub(r'\s+', '', str(b.get('token') or ''))
        if token.lower().startswith('bearer'):
            token = token[6:]
        if re.match(r'^(APP_USR|TEST)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-'
                    r'[0-9a-f]{4}-[0-9a-f]{12}$', token, re.I):
            return self._err(400, 'isso é a Public Key, não o Access Token — copie a linha '
                                  '"Access Token" logo abaixo dela (é bem mais comprida)')
        if token and len(token) < 20:
            return self._err(400, 'esse token parece curto — copie o Access Token inteiro')
        if not token:
            token = str(old.get('token') or '')
        if not token:
            return self._err(400, 'cole o Access Token do Mercado Pago')

        account = str(old.get('account') or '')
        if token != str(old.get('token') or ''):
            print('  MP: validando token de %d caracteres' % len(token), flush=True)
            try:
                me = _mp_call('GET', '/users/me', token)
                account = str(me.get('nickname') or me.get('email') or '')[:60]
            except urllib.error.HTTPError as e:
                body = ''
                try:
                    body = e.read().decode('utf-8', 'replace')
                except Exception:
                    pass
                print('  MP: token recusado (%s) %s' % (e.code, body[:300]), flush=True)
                if e.code in (401, 403):
                    return self._err(403, 'Mercado Pago recusou o token (invalid access token). '
                                          'Copie de novo o Access Token inteiro em Credenciais → '
                                          'Credenciais de produção — ele tem uns 70 caracteres e '
                                          'começa com APP_USR-.')
                return self._err(502, 'não consegui falar com o Mercado Pago agora (tente de novo)')
            except Exception as e:
                print('  MP: falha de rede ao validar (%s)' % e, flush=True)
                return self._err(502, 'não consegui falar com o Mercado Pago agora (tente de novo)')

        on = b.get('on')
        data['mp_cfg'] = {'token': token,
                          'on': bool(on) if on is not None else bool(old.get('on')),
                          'account': account,
                          'updatedAt': int(time.time())}
        save(data)
        return self._json({'ok': True, 'mp': mp_public(data)})

    def _mp_webhook(self, query):
        """O Mercado Pago avisa aqui. Confere na API e marca o pedido como pago."""
        b = self._body() or {}
        typ = str(b.get('type') or b.get('topic') or (query.get('type') or query.get('topic') or [''])[0])
        data_id = str((b.get('data') or {}).get('id') or (query.get('data.id') or query.get('id') or [''])[0])
        if typ != 'payment' or not data_id:
            return self._json({'ok': True})
        data = load()
        token = str(mp_cfg(data).get('token') or '')
        if not token:
            return self._json({'ok': True})
        try:
            pay = _mp_call('GET', '/v1/payments/%s' % quote(data_id), token)
        except Exception as e:
            print('  aviso: webhook do MP não verificou o pagamento %s (%s)' % (data_id, e), flush=True)
            return self._json({'ok': True})
        if str(pay.get('status')) != 'approved':
            return self._json({'ok': True})
        ref = str(pay.get('external_reference') or '')
        pid = str(pay.get('id') or data_id)

        def is_mine(o):
            return str(o.get('num')) == ref or str((o.get('pix') or {}).get('id') or '') == pid

        paid_o = None
        try:
            with state_tx():
                data = load()
                found = False
                for o in data.get('orders', []):
                    if not is_mine(o):
                        continue
                    found = True
                    if o.get('paid'):
                        break
                    if not _mp_amount_ok(pay, o):
                        print('  aviso: webhook do MP: pagamento %s com valor %s não bate com '
                              'o pedido %s (total %.2f) — ignorado'
                              % (pid, pay.get('transaction_amount'), o.get('num'),
                                 float(o.get('total') or 0)), flush=True)
                        break
                    o['paid'] = True
                    o['paidAt'] = int(time.time())
                    o['paidVia'] = 'mp'
                    if o.get('channel') == 'pdv':
                        o['status'] = 4
                    save(data)
                    paid_o = o
                    break

                if not found:
                    # Pix caiu depois do cliente cancelar: devolve o pedido já pago
                    for o in data.get('cancelled_orders', []):
                        if not is_mine(o):
                            continue
                        if not _mp_amount_ok(pay, o):
                            print('  aviso: pagamento %s não bate com o pedido cancelado %s'
                                  ' — não reabre' % (pid, o.get('num')), flush=True)
                            break
                        o['paid'] = True
                        o['paidAt'] = int(time.time())
                        o['paidVia'] = 'mp'
                        o['reopened'] = True
                        o['status'] = 1
                        data['orders'].insert(0, o)
                        data['orders'] = data['orders'][:300]
                        data['cancelled_orders'] = [x for x in data['cancelled_orders'] if x is not o]
                        save(data)
                        paid_o = o
                        break
        except TimeoutError:
            return self._json({'ok': True})   # o MP tenta de novo mais tarde

        if paid_o is not None:
            if paid_o.get('reopened'):
                print('  Pix pago (pedido cancelado): pedido %s reaberto'
                      % paid_o.get('num'), flush=True)
            else:
                print('  Pix pago: pedido %s' % paid_o.get('num'), flush=True)
            _push_pix_paid(data, paid_o)
        return self._json({'ok': True})

    # ---------- GET ----------

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path.startswith('/api/'):
            return self._api_get(path, query)

        # pasta sem barra final quebra links relativos (/painel → /painel.css)
        if not path.endswith('/'):
            full = os.path.normpath(os.path.join(BASE, unquote(path).lstrip('/')))
            if (full == BASE or full.startswith(BASE + os.sep)) and os.path.isdir(full):
                self.send_response(301)
                self.send_header('Location', path + '/')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return

        if path in ('/', ''):
            path = '/index.html'
        if path in ('/painel', '/painel/'):
            path = '/painel/index.html'

        return self._static(path)

    def _track_view(self, data, order):
        """Mapa + rota + posição de um pedido (cliente e motoboy)."""
        now = int(time.time())
        status = int(order.get('status') or 1)
        origin = store_origin_any(data)
        dest = order_dest(order)
        out = {'ok': True, 'num': order.get('num'), 'status': status,
               'paid': bool(order.get('paid')),
               'serverNow': now, 'staleAfter': TRACK_STALE,
               'origin': _pt(origin), 'dest': _pt(dest),
               'route': None, 'courier': None}
        if status < 3 or not origin or not dest:
            return out

        track = _track_all()
        ent = _track_ent(track, order.get('num'), True)
        route, changed = ensure_route(track, order.get('num'), origin, dest)
        if changed:
            _track_save(track, data)

        if route and route.get('coords'):
            coords = route['coords']
            n = len(coords) - 1
            idx = max(0, min(int(ent.get('idx') or 0), n))
            out['route'] = {'coords': coords,
                            'distanceM': route.get('distanceM'),
                            'durationS': route.get('durationS'),
                            'idx': idx,
                            'progress': round(idx / float(n), 4) if n > 0 else 0,
                            'source': route.get('source')}
        if status == 3:
            c = ent.get('courier')
            if isinstance(c, dict) and c.get('updatedAt'):
                out['courier'] = {'lat': c.get('lat'), 'lon': c.get('lon'),
                                  'heading': c.get('heading'),
                                  'speed': c.get('speed'), 'acc': c.get('acc'),
                                  'updatedAt': c.get('updatedAt'),
                                  'stale': now - int(c.get('updatedAt') or 0) > TRACK_STALE}
        return out

    def _api_get(self, path, query=None):
        query = query or {}

        # ping sem tocar no banco: o uptime check mantém o Render acordado
        # e deixa o Neon suspender quando a loja está sem movimento
        if path == '/api/ping':
            return self._json({'ok': True, 'ts': int(time.time())})

        if path == '/api/push/key':
            if _webpush is None:
                return self._json({'key': None})
            cfg = ensure_push_cfg()
            return self._json({'key': cfg['public'] if cfg else None})

        data = load()

        if path == '/api/menu':
            return self._json(public_menu(data))

        if path == '/api/slots':
            st = data['store']
            return self._json({'ok': True, 'sched': sched_cfg(st),
                               'days': sched_days(data, st)})

        if path == '/api/wa/order-status':
            # só a ponte do WhatsApp usa (segredo compartilhado WA_TOKEN)
            given = str(self.headers.get('X-Wa-Token') or '')
            if not WA_TOKEN or not hmac.compare_digest(given, WA_TOKEN):
                return self._err(401, 'não autorizado')
            ph = re.sub(r'\D', '', str((query.get('phone') or [''])[0]))
            if len(ph) < 8:
                return self._json({'ok': True, 'orders': []})

            def _same(digits):
                d = re.sub(r'\D', '', str(digits or ''))
                return bool(d) and d[-8:] == ph[-8:]

            found = []
            for o in data.get('orders', []):
                if _same(o.get('phone')):
                    po = public_order(o)
                    po['token'] = o.get('token') or ''
                    found.append(po)
                    if len(found) >= 3:
                        break
            if not found:
                for c in (data.get('cancelled_orders') or [])[:50]:
                    if _same(c.get('phone')) and \
                            int(time.time()) - int(c.get('cancelledAt') or 0) < 48 * 3600:
                        found.append({'num': c.get('num'), 'status': 0,
                                      'cancelled': True,
                                      'cancelReason': c.get('cancelReason') or 'customer',
                                      'total': c.get('total'), 'time': c.get('time'),
                                      'createdAt': c.get('createdAt'),
                                      'mode': 'pickup' if c.get('mode') == 'pickup' else 'delivery',
                                      'paid': bool(c.get('paid'))})
                        break
            return self._json({'ok': True, 'orders': found})

        if path == '/api/wa/customer':
            # última entrega conhecida do cliente (só a ponte do WhatsApp usa)
            given = str(self.headers.get('X-Wa-Token') or '')
            if not WA_TOKEN or not hmac.compare_digest(given, WA_TOKEN):
                return self._err(401, 'não autorizado')
            ph = re.sub(r'\D', '', str((query.get('phone') or [''])[0]))
            if len(ph) < 8:
                return self._json({'ok': True, 'customer': None})
            def _cust_same(digits):
                d = re.sub(r'\D', '', str(digits or ''))
                return bool(d) and d[-8:] == ph[-8:]
            cust = None
            for o in data.get('orders', []):
                if not _cust_same(o.get('phone')):
                    continue
                rec = {'name': str(o.get('name') or '')[:60],
                       'num': o.get('num'), 'time': o.get('time'),
                       'createdAt': o.get('createdAt')}
                if o.get('mode') != 'pickup' and (o.get('addr') or '').strip():
                    rec.update({'phone': re.sub(r'\D', '', str(o.get('phone') or '')),
                                'addr': str(o.get('addr') or '')[:200],
                                'cep': re.sub(r'\D', '', str(o.get('cep') or ''))[:8]})
                    cust = rec
                    break
                if cust is None:
                    cust = rec
            return self._json({'ok': True, 'customer': cust})

        if path == '/api/wa/delivery':
            # a ponte pergunta se o telefone tem entrega em andamento
            return self._wa_delivery(query)

        m = re.match(r'^/api/order/([^/]+)$', path)
        if m:
            if not rate_ok(self._ip()):
                return self._err(429, 'muitas consultas, aguarde um minuto')
            num = unquote(m.group(1))
            token = (query.get('t') or [''])[0]
            pix_sweep(data)
            o = next((x for x in data.get('orders', [])
                      if str(x.get('num')) == num), None)
            if not o:
                # pedido cancelado (ou Pix expirado): avisa o cliente em vez
                # de deixar a tela do Pix aberta para sempre
                c = next((x for x in (data.get('cancelled_orders') or [])
                          if str(x.get('num')) == num), None)
                if c and _token_eq(token, c.get('token')):
                    return self._json({'ok': True, 'order': {
                        'num': c.get('num'), 'status': 0, 'cancelled': True,
                        'cancelReason': c.get('cancelReason') or 'customer',
                        'paid': bool(c.get('paid'))}})
                return self._err(404, 'pedido não encontrado')
            if not _token_eq(token, o.get('token')):
                return self._err(404, 'pedido não encontrado')
            mp_verify(data, o)
            return self._json({'ok': True, 'order': public_order(o)})

        m = re.match(r'^/api/order/([^/]+)/track$', path)
        if m:
            ip = self._ip()
            num = unquote(m.group(1))
            token = (query.get('t') or [''])[0]
            if not rate_ok('trk:%s:%s' % (num, str(token)[:8]), 40):
                return self._err(429, 'muitas consultas, aguarde um instante')
            if not rate_ok(ip):
                return self._err(429, 'muitas consultas, aguarde um instante')
            o = next((x for x in data.get('orders', [])
                      if str(x.get('num')) == num), None)
            if not o or not _token_eq(token, o.get('token')):
                return self._err(404, 'pedido não encontrado')
            return self._json(self._track_view(data, o))

        if path == '/api/motoboy/order':
            ip = self._ip()
            if not rate_ok('mb:%s' % ip):
                return self._err(429, 'muitas consultas, aguarde um minuto')
            num = unquote((query.get('num') or [''])[0])
            token = (query.get('t') or [''])[0]
            o = next((x for x in data.get('orders', [])
                      if str(x.get('num')) == num), None)
            ok = bool(o) and _token_eq(token, o.get('mtoken'))
            if not ok:
                c = _courier_by_token(data, (query.get('m') or [''])[0])
                ok = bool(o and c and isinstance(o.get('courier'), dict)
                          and o['courier'].get('id') == c.get('id'))
            if not ok:
                return self._err(404, 'link inválido ou expirado')
            out = self._track_view(data, o)
            oview = public_order(o, hide_code=True)
            oview.update({
                'codeRequired': bool(o.get('deliveryCode')) and o.get('mode') != 'pickup',
                'phone': o.get('phone'), 'pay': o.get('pay'),
                'cashReceived': o.get('cashReceived') or 0, 'change': o.get('change') or 0,
                'store': str((data.get('store') or {}).get('name') or '')[:80],
                'items': [{'name': it.get('name'), 'qty': it.get('qty')}
                          for it in (o.get('items') or [])],
                'arrivedAt': int(o.get('arrivedAt') or 0),
            })
            out['order'] = oview
            return self._json(out)

        if path == '/api/motoboy/chat':
            return self._motoboy_chat_since(query)

        if path == '/api/courier/orders':
            return self._courier_orders(data, (query.get('m') or [''])[0])

        if path.startswith('/api/geo/'):
            if not rate_ok(self._ip()):
                return self._err(429, 'muitas consultas de CEP, aguarde um minuto')
            m = re.match(r'^/api/geo/cep/([^/]+)$', path)
            if m:
                cep = norm_cep(unquote(m.group(1)))
                if not cep:
                    return self._err(400, 'CEP inválido (use 8 números)')
                r = resolve_cep(cep)
                if not r.get('addr'):
                    return self._err(404, 'CEP não encontrado')
                return self._json(_geo_ent_json(cep, r))
            if path == '/api/geo/fee':
                cep = (query.get('cep') or [''])[0]
                if not norm_cep(cep):
                    return self._err(400, 'CEP inválido (use 8 números)')
                return self._json(calc_fee(data, cep))
            if path == '/api/geo/reverse':
                if not rate_ok('rev:%s' % self._ip(), 30):
                    return self._err(429, 'muitas consultas de localização, aguarde um minuto')
                try:
                    lat = float((query.get('lat') or [''])[0])
                    lon = float((query.get('lon') or [''])[0])
                except (TypeError, ValueError):
                    return self._err(400, 'localização inválida')
                if not (math.isfinite(lat) and math.isfinite(lon)) \
                        or abs(lat) > 90 or abs(lon) > 180:
                    return self._err(400, 'localização inválida')
                r = resolve_reverse(lat, lon)
                out = {'ok': bool(r.get('ok')), 'cep': r.get('cep') or '',
                       'addr': r.get('addr'), 'lat': r.get('lat'),
                       'lon': r.get('lon'), 'reason': r.get('reason') or ''}
                if not out['ok']:
                    far = out['reason'] == 'out_of_bounds'
                    out['error'] = ('sua localização está fora da área de entrega — digite o endereço'
                                    if far else
                                    'não consegui identificar sua rua agora — digite o CEP ou a rua')
                    return self._json(out, 422 if far else 502)
                return self._json(out)
            return self._err(404, 'rota não encontrada')

        m = re.match(r'^/api/admin/pdv/([\w-]+)$', path)
        if m:
            if not self._need_auth():
                return
            return self._pdv_info(unquote(m.group(1)), query)

        if path == '/api/admin/all':
            if not self._need_auth():
                return
            pix_sweep(data)
            data = dict(data)
            mp = mp_public(data)
            data.pop('mp_cfg', None)        # o token do Mercado Pago nunca sai daqui
            data.pop('push_cfg', None)      # a chave privada VAPID nunca sai daqui
            data.pop('admin', None)         # o PIN nunca sai daqui
            data['mp'] = mp
            data['orders'] = [admin_order(o) for o in data.get('orders', [])]
            data['pushDevices'] = len(data.pop('admin_push_subs', None) or [])
            data['appDevices'] = len(_all_app_subs(data))
            data.pop('broadcast_subs', None)
            data['couriers'] = [_courier_view(c) for c in (data.get('couriers') or [])
                                if isinstance(c, dict)]
            data['courier_cfg'] = {'on': bool((data.get('courier_cfg') or {}).get('on'))}
            data['store'] = dict(data['store'],
                                 openNow=is_open_now(data['store']),
                                 hoursText=hours_text(data['store']))
            return self._json(data)

        if path == '/api/admin/wa/status':
            if not self._need_auth():
                return
            return self._json(_wa_status())

        if path == '/api/admin/wa/config':
            if not self._need_auth():
                return
            cfg = _wa_settings()
            cfg['configured'] = bool(WA_URL and WA_TOKEN)
            return self._json(cfg)

        if path == '/api/admin/wa/qr.png':
            if not self._need_auth():
                return
            if not WA_URL or not WA_TOKEN:
                return self._err(400, 'ponte do WhatsApp não configurada')
            code, raw = _wa_http('GET', '/qr.png', timeout=8)
            if code != 200:
                return self._err(404, 'sem QR no momento')
            self.send_response(200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(raw)
            return

        if path == '/api/admin/orders':
            if not self._need_auth():
                return
            pix_sweep(data)
            changed = False
            for o in data.get('orders', []):
                # retirada na loja não tem motoboy — nunca gera link
                if (int(o.get('status') or 1) < 4 and not o.get('mtoken')
                        and o.get('mode') != 'pickup'):
                    o['mtoken'] = uuid.uuid4().hex[:16]   # link do motoboy p/ pedidos antigos
                    changed = True
            if changed:
                save(data)
            return self._json({'orders': [admin_order(o) for o in data.get('orders', [])]})

        if path == '/api/admin/backup':
            if not self._need_auth():
                return
            # sem a chave privada VAPID nem inscrições: o backup pode ir para
            # artefato público do GitHub e ninguém deve poder enviar push
            safe = json.loads(json.dumps(data, ensure_ascii=False))
            safe.pop('mp_cfg', None)         # backup público não leva o token do MP
            safe.pop('push_cfg', None)
            safe.pop('admin', None)          # backup público não leva o PIN
            safe.pop('admin_push_subs', None)
            safe.pop('broadcast_subs', None)
            # entregadores sem token/inscrições: restaurar gera links novos
            safe['couriers'] = [{k: v for k, v in c.items()
                                 if k not in ('token', 'push_subs')}
                                for c in (safe.get('couriers') or [])
                                if isinstance(c, dict)]
            for o in safe.get('orders', []):
                o.pop('push_subs', None)
            body = json.dumps(safe, ensure_ascii=False, indent=1).encode('utf-8')
            stamp = time.strftime('%Y-%m-%d')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Disposition',
                             'attachment; filename="backup-bolos-%s.json"' % stamp)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)
            return

        if path == '/api/admin/geo/test':
            if not self._need_auth():
                return
            cep = (query.get('cep') or [''])[0]
            origin = (query.get('origin') or [''])[0]
            if not norm_cep(cep):
                return self._err(400, 'CEP de destino inválido')
            st = dict(data['store'])
            cfg = delivery_cfg(st)
            cfg['mode'] = 'km'
            st['delivery'] = cfg
            if origin:
                ocep = norm_cep(origin)
                if not ocep:
                    return self._err(400, 'CEP de origem inválido')
                st['originCep'] = ocep
                st['originLat'] = None
                st['originLon'] = None
            elif not norm_cep(st.get('originCep')):
                return self._err(400, 'configure o CEP da loja primeiro')
            return self._json(calc_fee(dict(data, store=st), cep))

        return self._err(404, 'rota não encontrada')

    def _static(self, path):
        rel = unquote(path).replace('\\', '/').lstrip('/')

        if not rel or '\x00' in rel:
            return self._err(403, 'acesso negado')

        # resolve o caminho ANTES de decidir o que pode sair: "img/../data.json"
        # continua dentro da pasta e enganava a checagem do primeiro segmento.
        base_real = os.path.realpath(BASE)
        full = os.path.realpath(os.path.join(BASE, rel))
        if not (full == base_real or full.startswith(base_real + os.sep)):
            return self._err(403, 'acesso negado')

        rel_norm = os.path.relpath(full, base_real).replace(os.sep, '/')
        segs = rel_norm.split('/')
        if (any(s.lower() in PUBLIC_FILES_DENY for s in segs)
                or any(s.startswith('.') for s in segs)
                or rel_norm.lower().endswith(PUBLIC_EXT_DENY)):
            return self._err(403, 'acesso negado')

        # fotos novas enviadas pelo painel ficam no Postgres (hospedagem)
        if DB_MODE and rel_norm.startswith('uploads/'):
            got = db_get_upload(rel_norm.split('/', 1)[1])
            if got:
                _stored_mime, body = got
                # o tipo sai dos bytes, não do que foi gravado no banco
                mime = sniff_image(body) or 'application/octet-stream'
                self.send_response(200)
                self.send_header('Content-Type', mime)
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Cache-Control', 'public, max-age=86400')
                if mime == 'application/octet-stream':
                    self.send_header('Content-Disposition', 'attachment')
                self.end_headers()
                self.wfile.write(body)
                return

        if os.path.isdir(full):
            full = os.path.join(full, 'index.html')

        if not os.path.isfile(full):
            return self._err(404, 'arquivo não encontrado')

        ext = os.path.splitext(full)[1].lower()
        try:
            with open(full, 'rb') as f:
                body = f.read()
        except Exception:
            return self._err(500, 'erro ao ler arquivo')

        self.send_response(200)
        if ext == '.svg':
            # SVG navegado direto executa script no mesmo domínio: baixa em vez de abrir
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Disposition', 'attachment')
        elif ext == '.apk':
            # app do motoboy: o navegador baixa o arquivo, não tenta abrir
            self.send_header('Content-Type', MIME['.apk'])
            self.send_header('Content-Disposition',
                             'attachment; filename="%s"' % os.path.basename(full))
        else:
            self.send_header('Content-Type', MIME.get(ext, 'application/octet-stream'))
        self.send_header('Content-Length', str(len(body)))
        if ext in ('.html', '.css', '.js', '.webmanifest'):
            self.send_header('Cache-Control', 'no-cache')
        elif ext == '.apk':
            self.send_header('Cache-Control', 'public, max-age=300')
        elif ext in ('.png', '.webp', '.jpg', '.jpeg', '.svg', '.ico', '.mp4'):
            self.send_header('Cache-Control', 'public, max-age=86400')
        self.end_headers()
        self.wfile.write(body)

    # ---------- POST ----------

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        m = re.match(r'^/api/order/([^/]+)/push$', path)
        if m:
            return self._push_subscribe(unquote(m.group(1)), query)

        if path == '/api/mp/webhook':
            return self._mp_webhook(query)

        if path == '/api/auth':
            b = self._body()
            if pin_ok(self._ip(), b.get('pin')):
                return self._json({'ok': True})
            return self._err(401, 'PIN incorreto')

        if path == '/api/pin/forgot':
            return self._forgot_pin(self._body())

        if path == '/api/admin/pin':
            if not self._need_auth():
                return
            return self._change_pin(self._body())

        if path == '/api/admin/wa/pair':
            if not self._need_auth():
                return
            if not WA_URL or not WA_TOKEN:
                return self._err(400, 'ponte do WhatsApp não configurada')
            b = self._body()
            phone = re.sub(r'\D', '', str(b.get('phone') or ''))
            if not 10 <= len(phone) <= 15:
                return self._err(400, 'número inválido — use DDD + número')
            code, raw = _wa_http('POST', '/pair', {'phone': phone}, timeout=30)
            try:
                out = json.loads(raw.decode('utf-8'))
            except Exception:
                out = {'error': 'ponte não respondeu'}
            if code == 200 and out.get('code'):
                return self._json({'ok': True, 'code': out['code']})
            return self._json({'error': out.get('error') or 'falha ao gerar código'}, 502)

        if path == '/api/admin/wa/logout':
            if not self._need_auth():
                return
            if not WA_URL or not WA_TOKEN:
                return self._err(400, 'ponte do WhatsApp não configurada')
            code, raw = _wa_http('POST', '/logout', timeout=15)
            return self._json({'ok': code == 200}, 200 if code == 200 else 502)

        if path == '/api/admin/wa/test':
            if not self._need_auth():
                return
            if not WA_URL or not WA_TOKEN:
                return self._err(400, 'ponte do WhatsApp não configurada')
            st = _wa_status()
            user = re.sub(r'[^\d]', '', str(st.get('user') or '').split('@')[0].split(':')[0])
            store_wa = re.sub(r'\D', '', str((load().get('store') or {}).get('whatsapp') or ''))
            phone = user or store_wa
            if not phone:
                return self._err(400, 'sem número para o teste')
            code, raw = _wa_http('POST', '/send', {
                'phone': phone, 'num': 'TESTE', 'status': 'teste',
                'text': 'Teste do painel: avisos pelo WhatsApp estão funcionando ✅'}, timeout=15)
            try:
                out = json.loads(raw.decode('utf-8'))
            except Exception:
                out = {}
            if code == 200 and out.get('ok'):
                return self._json({'ok': True, 'phone': phone})
            return self._json({'error': out.get('error') or 'mensagem não saiu'}, 502)

        if path == '/api/admin/wa/test-voice':
            if not self._need_auth():
                return
            if not WA_URL or not WA_TOKEN:
                return self._err(400, 'ponte do WhatsApp não configurada')
            st = _wa_status()
            user = re.sub(r'[^\d]', '', str(st.get('user') or '').split('@')[0].split(':')[0])
            store_wa = re.sub(r'\D', '', str((load().get('store') or {}).get('whatsapp') or ''))
            phone = user or store_wa
            if not phone:
                return self._err(400, 'sem número para o teste')
            code, raw = _wa_http('POST', '/test-voice', {
                'phone': phone,
                'text': 'Oi! Sou a IA da %s. Quando você mandar áudio, eu respondo '
                        'por áudio também. 😊' % str((load().get('store') or {}).get('name') or 'loja')},
                timeout=45)
            try:
                out = json.loads(raw.decode('utf-8'))
            except Exception:
                out = {}
            if code == 200 and out.get('ok'):
                return self._json({'ok': True, 'phone': phone, 'voice': out.get('voice')})
            return self._json({'error': out.get('error') or 'áudio não saiu'}, 502)

        if path == '/api/admin/wa/resume':
            if not self._need_auth():
                return
            if not WA_URL or not WA_TOKEN:
                return self._err(400, 'ponte do WhatsApp não configurada')
            code, raw = _wa_http('POST', '/ai/resume', timeout=15)
            try:
                out = json.loads(raw.decode('utf-8'))
            except Exception:
                out = {}
            if code == 200 and out.get('ok'):
                return self._json({'ok': True, 'resumed': out.get('resumed', 0)})
            return self._json({'error': out.get('error') or 'não consegui reativar'}, 502)

        if path == '/api/admin/pdv':
            if not self._need_auth():
                return
            return self._create_pdv_sale(self._body())

        m = re.match(r'^/api/admin/pdv/([\w-]+)/(paid|cancel)$', path)
        if m:
            if not self._need_auth():
                return
            if m.group(2) == 'paid':
                return self._pdv_mark_paid(unquote(m.group(1)))
            return self._pdv_cancel(unquote(m.group(1)))

        if path == '/api/admin/mp':
            if not self._need_auth():
                return
            return self._save_mp(self._body())

        if path == '/api/admin/couriers':
            if not self._need_auth():
                return
            return self._courier_add(self._body())

        if path == '/api/admin/couriers/config':
            if not self._need_auth():
                return
            return self._courier_config(self._body())

        m = re.match(r'^/api/admin/orders/([\w-]+)/call$', path)
        if m:
            if not self._need_auth():
                return
            return self._call_courier(unquote(m.group(1)), self._body())

        m = re.match(r'^/api/admin/orders/([\w-]+)/cancel$', path)
        if m:
            if not self._need_auth():
                return
            return self._admin_cancel(unquote(m.group(1)), self._body())

        if path == '/api/admin/cash':
            if not self._need_auth():
                return
            return self._cash_add(self._body())

        if path == '/api/push/subscribe':
            return self._app_push_subscribe()

        if path == '/api/courier/push':
            return self._courier_push_subscribe((query.get('m') or [''])[0])

        m = re.match(r'^/api/order/([^/]+)/cancel$', path)
        if m:
            return self._cancel_order(unquote(m.group(1)), self._body())

        if path == '/api/orders':
            if not rate_ok('ord:%s' % self._ip(), 10, 60):
                return self._err(429, 'muitos pedidos seguidos — aguarde um minuto')
            return self._create_order(self._body())

        if path == '/api/motoboy/location':
            return self._motoboy_location(self._body())

        if path == '/api/motoboy/status':
            return self._motoboy_status(self._body())

        if path == '/api/motoboy/arrived':
            return self._motoboy_arrived(self._body())

        if path == '/api/motoboy/chat':
            return self._motoboy_chat_send(self._body())

        if path == '/api/wa/chat-incoming':
            return self._wa_chat_incoming(self._body())

        if path == '/api/upload':
            if not self._need_auth():
                return
            return self._upload(self._body())

        if path == '/api/admin/push':
            if not self._need_auth():
                return
            return self._admin_push_save()

        if path == '/api/admin/broadcast':
            if not self._need_auth():
                return
            return self._send_broadcast(self._body())

        if path == '/api/admin/products':
            if not self._need_auth():
                return
            return self._save_product(self._body(), None)

        if path == '/api/admin/icons':
            if not self._need_auth():
                return
            data = load()
            logo = os.path.join(BASE, data['store'].get('logo', ''))
            ok = make_icons(logo) if os.path.isfile(logo) else False
            return self._json({'ok': ok})

        return self._err(404, 'rota não encontrada')

    # ---------- PUT ----------

    def do_PUT(self):
        path = urlparse(self.path).path
        if not self._need_auth():
            return

        if path == '/api/admin/store':
            return self._save_store(self._body())

        if path == '/api/admin/wa/config':
            return self._save_wa_config(self._body())

        m = re.match(r'^/api/admin/products/([\w-]+)$', path)
        if m:
            return self._save_product(self._body(), m.group(1))

        m = re.match(r'^/api/admin/couriers/([0-9a-f]+)$', path)
        if m:
            return self._courier_update(m.group(1), self._body())

        m = re.match(r'^/api/admin/orders/([\w-]+)$', path)
        if m:
            b = self._body()
            try:
                with state_tx():
                    data = load()
                    for o in data.get('orders', []):
                        if str(o.get('num')) == m.group(1):
                            old = int(o.get('status') or 1)
                            new = old
                            if 'status' in b:
                                try:
                                    st = int(b.get('status'))
                                except (TypeError, ValueError):
                                    return self._err(400, 'status inválido')
                                if st < 1 or st > 4:
                                    return self._err(400, 'status inválido')
                                new = st
                                o['status'] = st
                                if st == 3:
                                    ensure_delivery_code(o)   # aviso "a caminho" leva o código
                            # pagamento na entrega (dinheiro/cartão): o operador confirma
                            # que o cliente pagou — o caixa passa a contar o pedido
                            if b.get('paid') is True and not o.get('paid'):
                                o['paid'] = True
                                o['paidAt'] = int(time.time())
                                o['paidVia'] = 'manual'
                            save(data)
                            break
                    else:
                        return self._err(404, 'pedido não encontrado')
            except TimeoutError:
                return self._err(503, 'loja ocupada agora — tente de novo em instantes')
            if new == 4:
                _track_drop(data, o.get('num'))   # encerra o rastreio
            if new in (3, 4) and new != old:
                _push_notify(data, o, new)        # avisa o cliente (push)
                # agradecimento só na retirada aqui; delivery espera o motoboy
                _wa_notify(o, new, thanks=(o.get('mode') == 'pickup'))
            return self._json({'ok': True, 'order': o})

        return self._err(404, 'rota não encontrada')

    # ---------- DELETE ----------

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        if not self._need_auth():
            return

        m = re.match(r'^/api/admin/couriers/([0-9a-f]+)$', path)
        if m:
            return self._courier_delete(m.group(1), query)

        m = re.match(r'^/api/admin/orders/([\w-]+)$', path)
        if m:
            num = m.group(1)
            try:
                with state_tx():
                    data = load()
                    order = next((o for o in data.get('orders', []) if str(o.get('num')) == num), None)
                    if not order:
                        return self._err(404, 'pedido não encontrado')
                    data['orders'] = [o for o in data.get('orders', []) if o is not order]
                    # Pedido que ainda não foi entregue nem pago: a criação tinha
                    # reservado o estoque, então excluir devolve os itens à prateleira.
                    # Venda concluída é só limpeza de lista — o produto já saiu.
                    if (not order.get('paid') and not order.get('stockRestored')
                            and int(order.get('status') or 1) < 4):
                        prods = {p['id']: p for p in data.get('products', [])}
                        for it in order.get('items') or []:
                            p = prods.get(it.get('pid'))
                            if p and p.get('stock') is not None:
                                p['stock'] = int(p['stock']) + int(it.get('qty') or 0)
                    save(data)
            except TimeoutError:
                return self._err(503, 'loja ocupada agora — tente de novo em instantes')
            # apaga também o rastreio (posição do motoboy, rota em cache)
            track = _track_all()
            track.get('orders', {}).pop(num, None)
            _track_save(track, data)
            return self._json({'ok': True})

        if path == '/api/admin/broadcast':
            # apaga um aviso enviado ({id} ou, nos antigos, {at}) ou limpa a lista (sem id)
            b = self._body()
            bid = str(b.get('id') or '').strip()
            data = load()
            log = data.get('broadcast_log') or []
            at = None
            if b.get('at') is not None:
                try:
                    at = int(b.get('at'))
                except (TypeError, ValueError):
                    return self._err(400, 'aviso inválido')
            if bid or at is not None:
                if bid:
                    kept = [e for e in log if str(e.get('id') or '') != bid]
                    # avisos antigos não têm id: tenta pelo horário
                    if len(kept) == len(log) and at is not None:
                        kept = [e for e in log if int(e.get('at') or 0) != at]
                else:
                    kept = [e for e in log if int(e.get('at') or 0) != at]
                if len(kept) == len(log):
                    return self._err(404, 'aviso não encontrado')
            else:
                kept = []
            data['broadcast_log'] = kept
            data['broadcast_log'] = kept
            save(data)
            return self._json({'ok': True, 'kept': len(kept)})

        if path == '/api/admin/push':
            b = self._body()
            ep = str(b.get('endpoint') or '').strip()
            data = load()
            subs = data.get('admin_push_subs') or []
            kept = [s for s in subs if s.get('endpoint') != ep]
            if len(kept) != len(subs):
                data['admin_push_subs'] = kept
                save(data)
            return self._json({'ok': True, 'count': len(data.get('admin_push_subs') or [])})

        m = re.match(r'^/api/admin/products/([\w-]+)$', path)
        if not m:
            return self._err(404, 'rota não encontrada')
        data = load()
        before = len(data['products'])
        data['products'] = [p for p in data['products'] if p.get('id') != m.group(1)]
        if len(data['products']) == before:
            return self._err(404, 'produto não encontrado')
        save(data)
        return self._json({'ok': True})

    # ---------- ações ----------

    def _app_push_subscribe(self):
        """Inscrição global do aparelho do cliente (recebe avisos da loja)."""
        if _webpush is None:
            return self._err(503, 'avisos indisponíveis nesta versão')
        if not rate_ok('bsub:%s' % self._ip(), 20):
            return self._err(429, 'muitas inscrições, aguarde um minuto')
        sub = _clean_sub(self._body())
        if not sub:
            return self._err(400, 'inscrição inválida')
        with LOCK:
            data = load()
            subs = [s for s in (data.get('broadcast_subs') or [])
                    if s.get('endpoint') != sub['endpoint']]
            sub['addedAt'] = int(time.time())
            subs.append(sub)
            data['broadcast_subs'] = subs[-_BROADCAST_MAX:]
            save(data)
            count = len(_all_app_subs(data))
        return self._json({'ok': True, 'subscribers': count})

    def _send_broadcast(self, b):
        """Envia um aviso promocional para todos os aparelhos dos clientes."""
        if _webpush is None:
            return self._err(503, 'avisos indisponíveis nesta versão')
        title = str(b.get('title') or '').strip()[:70]
        body = str(b.get('body') or '').strip()[:180]
        url = str(b.get('url') or '').strip()[:300]
        if not title or not body:
            return self._err(400, 'título e mensagem são obrigatórios')
        if url and not (url.startswith('/') or url.startswith('https://')):
            return self._err(400, 'link inválido')
        if not rate_ok('bc:%s' % self._ip(), 6, 60):
            return self._err(429, 'muitos avisos seguidos — aguarde um minuto')
        with LOCK:
            data = load()
            subs = _all_app_subs(data)
            entry = {'id': uuid.uuid4().hex[:10], 'title': title, 'body': body,
                     'url': url, 'at': int(time.time()), 'total': len(subs)}
            log = data.get('broadcast_log') or []
            log.insert(0, entry)
            data['broadcast_log'] = log[:30]
            save(data)
        if not subs:
            return self._json({'ok': True, 'targets': 0,
                               'message': 'nenhum aparelho inscrito ainda'})
        threading.Thread(target=_push_broadcast, daemon=True,
                         args=(title, body, url, subs)).start()
        return self._json({'ok': True, 'targets': len(subs)})

    def _admin_push_save(self):
        """Guarda a inscrição de push do aparelho que está com o painel aberto."""
        if _webpush is None:
            return self._err(503, 'avisos indisponíveis nesta versão')
        if not rate_ok('apush:%s' % self._ip(), 20):
            return self._err(429, 'muitas inscrições, aguarde um minuto')
        sub = _clean_sub(self._body())
        if not sub:
            return self._err(400, 'inscrição inválida')
        with LOCK:
            data = load()
            subs = [s for s in (data.get('admin_push_subs') or [])
                    if s.get('endpoint') != sub['endpoint']]
            subs.append(sub)
            data['admin_push_subs'] = subs[-_ADMIN_PUSH_MAX:]
            save(data)
            count = len(data['admin_push_subs'])
        return self._json({'ok': True, 'count': count})

    def _push_subscribe(self, num, query):
        """Guarda a inscrição de push do aparelho para este pedido."""
        if _webpush is None:
            return self._err(503, 'avisos indisponíveis nesta versão')
        if not rate_ok('pweb:%s' % self._ip(), 30):
            return self._err(429, 'muitas inscrições, aguarde um minuto')
        token = (query.get('t') or [''])[0]
        sub = _clean_sub(self._body())
        if not sub:
            return self._err(400, 'inscrição inválida')
        with LOCK:
            data = load()
            o = next((x for x in data.get('orders', [])
                      if str(x.get('num')) == num), None)
            if not o or not _token_eq(token, o.get('token')):
                return self._err(404, 'pedido não encontrado')
            # guarda a inscrição mesmo se o pedido já avançou: um pedido novo com
            # o mesmo número (ou uma aba aberta há tempo) não pode ficar sem aviso
            subs = [s for s in (o.get('push_subs') or [])
                    if s.get('endpoint') != sub['endpoint']]
            subs.append(sub)
            o['push_subs'] = subs[-PUSH_MAX_SUBS:]
            save(data)
            count = len(o['push_subs'])
        return self._json({'ok': True, 'count': count})

    def _cash_add(self, b):
        """Lançamentos do caixa: sangria (retirada) e fechamento do dia.

        Guarda o histórico no próprio banco. O fechamento leva junto o retrato
        do dia (esperado, contado, diferença) para a conferência depois."""
        t = str(b.get('type') or '')
        if t not in ('sangria', 'fechamento'):
            return self._err(400, 'tipo inválido')
        try:
            amount = round(float(b.get('amount') or 0), 2)
        except (TypeError, ValueError):
            return self._err(400, 'valor inválido')
        if amount < 0 or amount > 1000000:
            return self._err(400, 'valor inválido')
        entry = {
            'id': uuid.uuid4().hex[:10],
            'type': t,
            'amount': amount,
            'note': str(b.get('note') or '').strip()[:140],
            'at': int(time.time()),
        }
        if t == 'fechamento':
            for k in ('expected', 'counted', 'diff', 'sales', 'sangria'):
                try:
                    entry[k] = round(float(b.get(k) or 0), 2)
                except (TypeError, ValueError):
                    entry[k] = 0.0
            day = str(b.get('day') or '')
            entry['day'] = day if re.match(r'^\d{4}-\d{2}-\d{2}$', day) else time.strftime('%Y-%m-%d')
        data = load()
        data['cash'] = ([entry] + (data.get('cash') or []))[:200]
        save(data)
        return self._json({'ok': True, 'entry': entry})

    def _save_store(self, b):
        data = load()
        st = data['store']
        for k in ('name', 'tagline', 'logo', 'whatsapp', 'hours', 'address'):
            if k in b:
                st[k] = str(b[k])[:200]
        if 'city' in b:
            st['city'] = str(b['city'] or '').strip()[:80]
        if 'uf' in b:
            u = re.sub(r'[^A-Za-z]', '', str(b['uf'] or '')).upper()[:2]
            st['uf'] = u if len(u) == 2 else ''
        if 'email' in b:
            em = str(b['email'] or '').strip().lower()[:120]
            st['email'] = em if re.match(r'^[^@\s]+@[^@\s]+\.[^@\s]+$', em) else ''
        for k in ('fee', 'minOrder'):
            if k in b:
                try:
                    st[k] = max(0.0, round(float(b[k]), 2))
                except (TypeError, ValueError):
                    pass
        if 'open' in b:
            st['open'] = bool(b['open'])
        if 'hoursAuto' in b:
            st['hoursAuto'] = bool(b['hoursAuto'])
        if isinstance(b.get('schedule'), list):
            st['schedule'] = schedule_cfg({'schedule': b['schedule']})
        if isinstance(b.get('sched'), dict):
            d = b['sched']
            cfg = sched_cfg(st)
            if 'on' in d:
                cfg['on'] = d.get('on') is not False
            if 'pickup' in d:
                cfg['pickup'] = d.get('pickup') is not False
            try:
                cfg['leadMin'] = max(0, min(10080, int(d.get('leadMin', cfg['leadMin']))))
            except (TypeError, ValueError):
                pass
            try:
                cfg['slotCap'] = max(0, min(50, int(d.get('slotCap', cfg['slotCap']))))
            except (TypeError, ValueError):
                pass
            st['sched'] = cfg
        if 'originCep' in b:
            cep = norm_cep(b['originCep'])
            if cep != norm_cep(st.get('originCep')):
                st['originLat'] = None
                st['originLon'] = None
            st['originCep'] = cep
        # ponto exato da loja marcado no mapa do painel (tem prioridade sobre
        # o CEP; some sozinho se o CEP for trocado)
        for k in ('originLat', 'originLon'):
            if k in b:
                try:
                    st[k] = None if b[k] in (None, '') else round(float(b[k]), 6)
                except (TypeError, ValueError):
                    pass
        try:
            if not _inside_brazil(float(st.get('originLat')), float(st.get('originLon'))):
                st['originLat'] = st['originLon'] = None
        except (TypeError, ValueError):
            st['originLat'] = st['originLon'] = None
        if isinstance(b.get('delivery'), dict):
            d = b['delivery']
            cfg = delivery_cfg(st)
            if d.get('mode') in ('fixed', 'km'):
                cfg['mode'] = d['mode']
            for k in ('base', 'perKm', 'minFee'):
                if k in d:
                    try:
                        cfg[k] = max(0.0, round(float(d[k]), 2))
                    except (TypeError, ValueError):
                        pass
            if 'maxKm' in d:
                try:
                    cfg['maxKm'] = max(0.0, min(100.0, round(float(d['maxKm']), 1)))
                except (TypeError, ValueError):
                    pass
            if 'roadFactor' in d:
                try:
                    cfg['roadFactor'] = max(1.0, min(3.0, round(float(d['roadFactor']), 2)))
                except (TypeError, ValueError):
                    pass
            st['delivery'] = cfg
        if isinstance(b.get('banners'), list):
            st['banners'] = banners_cfg(st, b['banners'])
        if isinstance(b.get('extras'), list):
            st['extras'] = extras_cfg(st, b['extras'])
        if isinstance(b.get('categories'), list):
            st['categories'] = cats_cfg(st, b['categories'])
        if isinstance(b.get('popup'), dict):
            st['popup'] = popup_cfg(st, b['popup'])
        if isinstance(b.get('sizes'), list):
            st['sizes'] = sizes_cfg(st, b['sizes'])
        if isinstance(b.get('popular'), list):
            st['popular'] = popular_cfg({'popular': b['popular']})
        if isinstance(b.get('suggest'), list):
            st['suggest'] = suggest_cfg({'suggest': b['suggest']})
        if isinstance(b.get('coupons'), dict):
            clean = {}
            for code, pct in b['coupons'].items():
                code = str(code).upper().strip()[:20]
                if not code:
                    continue
                try:
                    v = float(pct)
                except (TypeError, ValueError):
                    continue
                if 0 < v < 1:
                    clean[code] = round(v, 3)
            st['coupons'] = clean
            # Regras dos cupons que ficaram. "uses" é contado pelo servidor:
            # o valor antigo é preservado e o que vem do painel é ignorado.
            old_rules = st.get('couponRules')
            old_rules = old_rules if isinstance(old_rules, dict) else {}
            incoming = b.get('couponRules')
            incoming = incoming if isinstance(incoming, dict) else {}
            rules = {}
            for code in clean:
                r = coupon_rule({'couponRules': old_rules}, code)
                raw = incoming.get(code)
                if isinstance(raw, dict):
                    if 'active' in raw:
                        r['active'] = raw.get('active') is not False
                    until = str(raw.get('until') or '')
                    r['until'] = until if re.match(r'^\d{4}-\d{2}-\d{2}$', until) else ''
                    try:
                        r['maxUses'] = max(0, min(100000, int(raw.get('maxUses') or 0)))
                    except (TypeError, ValueError):
                        r['maxUses'] = 0
                    try:
                        r['minOrder'] = max(0.0, round(float(raw.get('minOrder') or 0), 2))
                    except (TypeError, ValueError):
                        r['minOrder'] = 0.0
                rules[code] = r
            st['couponRules'] = rules
        save(data)
        out = dict(st)
        out['openNow'] = is_open_now(st)
        out['hoursText'] = hours_text(st)
        return self._json({'ok': True, 'store': out})

    def _save_wa_config(self, b):
        data = load()
        wa = dict(data.get('wa') or {})
        for k in ('notify', 'typing', 'welcome', 'aiEnabled', 'aiOrders',
                  'aiVoice', 'aiVoiceAlways'):
            if k in b:
                wa[k] = b[k] is not False
        if 'aiVoiceName' in b:
            wa['aiVoiceName'] = _wa_voice_name(b.get('aiVoiceName'))
        if 'aiPersona' in b:
            wa['aiPersona'] = str(b.get('aiPersona') or '')[:2000]
        if 'aiName' in b:
            wa['aiName'] = str(b.get('aiName') or '')[:40]
        if 'welcomeText' in b:
            wa['welcomeText'] = str(b.get('welcomeText') or '')[:2000]
        if 'welcomeLink' in b:
            link = str(b.get('welcomeLink') or '').strip()[:300]
            if link and not re.match(r'^https?://', link):
                link = 'https://' + link
            wa['welcomeLink'] = link
        data['wa'] = wa
        save(data)
        synced = _wa_push_cfg()
        cfg = _wa_settings(load())
        cfg['synced'] = synced
        return self._json(cfg)

    def _save_product(self, b, pid):
        data = load()
        prods = data['products']

        if pid is None:
            name = str(b.get('name') or '').strip()
            if not name:
                return self._err(400, 'nome é obrigatório')
            pid = slug(name)
            base_id, n = pid, 2
            while any(p.get('id') == pid for p in prods):
                pid = '%s-%d' % (base_id, n)
                n += 1
            prods.append({'id': pid, 'name': name, 'cat': 'bolos', 'price': 0.0,
                          'rating': 4.8, 'time': 'Encomenda · 1 dia', 'kcal': 0, 'tag': '',
                          'img': '', 'desc': '', 'active': True, 'stock': None,
                          'extras': None, 'sizes': None})

        p = next((x for x in prods if x.get('id') == pid), None)
        if not p:
            return self._err(404, 'produto não encontrado')

        if 'name' in b:
            p['name'] = str(b['name']).strip()[:80] or p['name']
        if 'cat' in b:
            p['cat'] = str(b['cat'])[:24]
        if 'desc' in b:
            p['desc'] = str(b['desc'])[:400]
        if 'tag' in b:
            p['tag'] = str(b['tag'])[:30]
        if 'time' in b:
            p['time'] = str(b['time'])[:30]
        if 'img' in b:
            p['img'] = str(b['img'])[:200]
        if 'price' in b:
            try:
                p['price'] = max(0.0, round(float(b['price']), 2))
            except (TypeError, ValueError):
                pass
        if 'kcal' in b:
            try:
                p['kcal'] = max(0, int(float(b['kcal'])))
            except (TypeError, ValueError):
                pass
        if 'rating' in b:
            try:
                p['rating'] = min(5.0, max(0.0, round(float(b['rating']), 1)))
            except (TypeError, ValueError):
                pass
        if 'active' in b:
            p['active'] = bool(b['active'])
        if 'stock' in b:
            if b['stock'] is None or b['stock'] == '':
                p['stock'] = None
            else:
                try:
                    p['stock'] = max(0, int(float(b['stock'])))
                except (TypeError, ValueError):
                    p['stock'] = None
        if 'extras' in b:
            if b['extras'] is None:
                p['extras'] = None   # None = todos os adicionais da loja
            elif isinstance(b['extras'], list):
                ids = []
                for eid in b['extras'][:24]:
                    eid = str(eid or '').strip()[:40]
                    if eid and eid not in ids:
                        ids.append(eid)
                p['extras'] = ids
        if 'sizes' in b:
            if b['sizes'] is None:
                p['sizes'] = None    # None = todos os tamanhos da loja
            elif isinstance(b['sizes'], list):
                ids = []
                for sid in b['sizes'][:6]:
                    sid = str(sid or '').strip()[:30]
                    if sid and sid not in ids:
                        ids.append(sid)
                p['sizes'] = ids

        save(data)
        return self._json({'ok': True, 'product': p})

    def _upload(self, b):
        data_url = b.get('data') or ''
        if not data_url:
            return self._err(400, 'imagem vazia')
        if ',' in data_url:
            _head, data_url = data_url.split(',', 1)

        try:
            raw = base64.b64decode(data_url, validate=False)
        except Exception:
            return self._err(400, 'base64 inválido')

        if not raw or len(raw) > MAX_UPLOAD:
            return self._err(413, 'imagem muito grande (máx. 4 MB)')

        # o tipo vem dos bytes: SVG/HTML disfarçado de imagem é recusado
        mime = sniff_image(raw)
        if not mime:
            return self._err(415, 'envie uma imagem JPG, PNG, WebP ou GIF')

        ext = {'image/webp': 'webp', 'image/jpeg': 'jpg',
               'image/png': 'png', 'image/gif': 'gif'}[mime]
        name = 'p%s.%s' % (uuid.uuid4().hex[:10], ext)
        if DB_MODE:
            db_put_upload(name, mime, raw)
        else:
            os.makedirs(UPLOAD_DIR, exist_ok=True)
            with open(os.path.join(UPLOAD_DIR, name), 'wb') as f:
                f.write(raw)

        return self._json({'ok': True, 'path': 'uploads/' + name})

    def _create_order(self, b):
        items = b.get('items') or []
        if not isinstance(items, list) or not items:
            return self._err(400, 'carrinho vazio')

        data = load()
        st = data['store']
        cfg = sched_cfg(st)
        mode = 'pickup' if str(b.get('mode') or '') == 'pickup' else 'delivery'
        if mode == 'pickup' and not cfg['pickup']:
            return self._err(409, 'retirada na loja não está disponível')

        # entrega precisa de WhatsApp: é por ele que o motoboy avisa o cliente
        phone = re.sub(r'\D', '', str(b.get('phone') or ''))[:13]
        if mode == 'delivery' and len(phone) < 10:
            return self._err(409, 'informe o WhatsApp com DDD para a entrega')
        scheduled = str(b.get('scheduled') or '').strip()[:16]
        if scheduled:
            # encomenda para outro horário vale mesmo com a loja fechada agora
            msg = sched_check(data, st, scheduled)
            if msg:
                return self._err(409, msg)
        elif not is_open_now(st):
            return self._err(409, 'a loja está fechada no momento')

        prods = {p['id']: p for p in data['products']}
        for bp in banner_products(st):
            prods.setdefault(bp['id'], bp)
        total = 0.0
        clean = []

        for it in items:
            pid = it.get('pid')
            p = prods.get(pid)
            if not p or p.get('active') is False:
                return self._err(409, 'produto indisponível: %s' % pid)
            try:
                qty = max(1, min(50, int(it.get('qty') or 1)))
            except (TypeError, ValueError):
                return self._err(400, 'item inválido')
            unit, sz, exs = item_price(p, st, it.get('size'), it.get('extras'))
            stock = p.get('stock')
            if stock is not None and stock < qty:
                return self._err(409, 'sem estoque: %s' % p['name'])
            total += unit * qty
            clean.append({'pid': pid, 'name': p['name'], 'img': p.get('img', ''),
                          'qty': qty, 'unit': unit,
                          'size': sz['label'] if sz and float(sz.get('extra') or 0) > 0 else None,
                          'extras': [e['label'] for e in exs],
                          'note': str(it.get('note') or '')[:200]})

        # (a baixa de estoque acontece só dentro do state_tx, com o estado fresco)

        # retirada na loja: sem taxa, sem CEP e sem ponto de entrega
        cep = ''
        geo = {}
        dest = None
        if mode == 'pickup':
            fee = 0.0
        else:
            cep = norm_cep(b.get('cep'))
            geo = calc_fee(data, cep)
            if not geo.get('ok'):
                return self._err(409, 'não entregamos nesse endereço (%.1f km)'
                                 % (geo.get('km') or 0))
            fee = float(geo.get('fee') or 0)

            # coordenadas do destino para o mapa (modo fixo também resolve)
            try:
                if geo.get('lat') is not None and geo.get('lon') is not None:
                    dest = (float(geo['lat']), float(geo['lon']))
            except (TypeError, ValueError):
                dest = None
            if dest is None and cep:
                r = resolve_cep(cep)
                if r.get('lat') is not None:
                    dest = (float(r['lat']), float(r['lon']))
        # cupom: o app mostra o desconto no carrinho, então o servidor precisa
        # aplicar o mesmo desconto (senão o total do Pix e do rastreio divergem)
        subtotal = round(total, 2)

        # Pedido mínimo configurado no painel (Loja → Entrega), em R$.
        # Vale só para pedidos do app — o PDV de balcão não tem mínimo.
        try:
            min_order = round(float(st.get('minOrder') or 0), 2)
        except (TypeError, ValueError):
            min_order = 0.0
        if min_order > 0 and subtotal < min_order:
            return self._err(409, 'pedido mínimo de R$ %.2f (sem contar a entrega) — faltam R$ %.2f'
                             % (min_order, min_order - subtotal))
        coupon = str(b.get('coupon') or '').upper().strip()[:20]
        pct = 0.0
        cps = st.get('coupons')
        if coupon and isinstance(cps, dict):
            try:
                pct = float(cps.get(coupon) or 0)
            except (TypeError, ValueError):
                pct = 0.0
        pct = max(0.0, min(0.9, pct))
        # Regras do cupom (validade, limite de usos, pedido mínimo): o app
        # esconde os indisponíveis, mas quem decide é sempre o servidor.
        rule = None
        if coupon and pct > 0:
            rule = coupon_rule(st, coupon)
            today = time.strftime('%Y-%m-%d')
            if not rule['active']:
                return self._err(409, 'o cupom %s não está mais válido' % coupon)
            if rule['until'] and today > rule['until']:
                return self._err(409, 'o cupom %s expirou' % coupon)
            if rule['maxUses'] and rule['uses'] >= rule['maxUses']:
                return self._err(409, 'o cupom %s esgotou os usos' % coupon)
            if rule['minOrder'] and subtotal < rule['minOrder']:
                return self._err(409, 'o cupom %s vale em pedidos a partir de R$ %.2f'
                                 % (coupon, rule['minOrder']))
        discount = round(subtotal * pct, 2) if pct > 0 else 0.0
        if coupon and discount <= 0:
            return self._err(409, 'o cupom %s não está mais válido' % coupon)

        # cancelados também contam na numeração: evita dois pedidos com o mesmo número
        nums = [int(o.get('num', 0)) for o in (data['orders'] + (data.get('cancelled_orders') or []))
                if str(o.get('num', '')).isdigit()]
        num = (max(nums) + 1) if nums else 1001

        pay_val = str(b.get('pay') or 'pix')[:20]
        try:
            cash_received = round(float(b.get('cashReceived') or 0), 2)
        except (TypeError, ValueError):
            cash_received = 0.0
        if not (0 < cash_received <= 10000):
            cash_received = 0.0
        order_total = round(max(0.0, subtotal - discount) + fee, 2)
        if pay_val == 'cash' and cash_received and cash_received < order_total:
            return self._err(409, 'o troco para R$ %.2f é menor que o total R$ %.2f'
                             % (cash_received, order_total))

        order = {
            'num': str(num),
            'items': clean,
            'subtotal': subtotal,
            'discount': discount,
            'coupon': coupon if discount > 0 else '',
            'fee': round(fee, 2),
            'total': order_total,
            'pay': pay_val,
            'cashReceived': cash_received if pay_val == 'cash' else 0,
            'change': round(cash_received - order_total, 2)
                      if pay_val == 'cash' and cash_received else 0.0,
            'name': str(b.get('name') or '')[:60],
            'phone': phone,
            'token': uuid.uuid4().hex[:16],
            # retirada na loja não tem link de motoboy nem código de entrega
            'mtoken': '' if mode == 'pickup' else uuid.uuid4().hex[:16],
            'deliveryCode': '' if mode == 'pickup' else new_delivery_code(),
            'mode': mode,
            'cep': '' if mode == 'pickup' else (geo.get('cep') or cep),
            'km': geo.get('km'),
            'feeSource': 'pickup' if mode == 'pickup' else geo.get('source'),
            'destLat': round(dest[0], 5) if dest else None,
            'destLon': round(dest[1], 5) if dest else None,
            'addr': str((st.get('address') if mode == 'pickup' else b.get('addr'))
                        or st.get('address') or '')[:200],
            'time': time.strftime('%H:%M'),
            'createdAt': int(time.time()),
            'status': 1,
            'paid': False,
        }
        if scheduled:
            order['scheduled'] = scheduled
        if mode != 'pickup' and cep and not str(b.get('addr') or '').strip():
            _a = (resolve_cep(cep).get('addr') or {})
            if _a.get('street'):
                order['addr'] = ', '.join(x for x in (_a['street'], _a.get('district'),
                                                      _a.get('city')) if x)[:200]

        # Seção crítica: reconfere estoque e cupom no estado fresco, escolhe o
        # número e grava. Assim dois pedidos simultâneos não pegam o mesmo
        # número nem vendem o mesmo último item — o save de um não apaga o outro.
        try:
            with state_tx():
                data = load()
                prods = {p['id']: p for p in data['products']}
                for bp in banner_products(data['store']):
                    prods.setdefault(bp['id'], bp)
                for it in clean:
                    p = prods.get(it['pid'])
                    if not p or p.get('active') is False:
                        return self._err(409, 'produto indisponível: %s' % it['pid'])
                    stock = p.get('stock')
                    if stock is not None and stock < it['qty']:
                        return self._err(409, 'sem estoque: %s' % p['name'])
                if rule is not None and discount > 0:
                    fresh = coupon_rule(data['store'], coupon)
                    today = time.strftime('%Y-%m-%d')
                    if (not fresh['active'] or (fresh['until'] and today > fresh['until'])
                            or (fresh['maxUses'] and fresh['uses'] >= fresh['maxUses'])):
                        return self._err(409, 'o cupom %s não está mais válido' % coupon)
                # cancelados também contam na numeração: evita número repetido
                nums = [int(o.get('num', 0)) for o in
                        (data['orders'] + (data.get('cancelled_orders') or []))
                        if str(o.get('num', '')).isdigit()]
                order['num'] = str((max(nums) + 1) if nums else 1001)
                for it in clean:
                    p = prods[it['pid']]
                    if p.get('stock') is not None:
                        p['stock'] = max(0, p['stock'] - it['qty'])
                if rule is not None and discount > 0:
                    bump_coupon_use(data['store'], coupon)
                data['orders'].insert(0, order)
                data['orders'] = data['orders'][:300]
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')

        # Pix automático: cobra na conta do Mercado Pago configurada no painel.
        # Chamada de rede, fica fora do lock. Se o MP falhar, o pedido é criado
        # do mesmo jeito (pix fica de fora).
        if order['pay'] == 'pix':
            pix = mp_pix(data, order, self._base_url())
            if pix:
                order['pix'] = pix
                try:
                    with state_tx():
                        d2 = load()
                        for o2 in d2.get('orders', []):
                            if str(o2.get('num')) == order['num']:
                                o2['pix'] = pix
                                save(d2)
                                break
                except Exception as e:
                    print('  aviso: Pix do pedido %s criado mas não gravado (%s)'
                          % (order['num'], e), flush=True)

        _push_notify_admin(data, order)

        # resposta pública: sem o mtoken (o link do motoboy só sai pelo painel)
        return self._json({'ok': True,
                           'order': {k: v for k, v in order.items() if k != 'mtoken'}})

    def _cancel_order(self, num, b):
        """Cliente desistiu do Pix: cancela e some com o pedido não pago."""
        if not rate_ok('cx:%s' % self._ip(), 20):
            return self._err(429, 'muitas tentativas, aguarde um instante')
        try:
            with state_tx():
                data = load()
                o = next((x for x in data.get('orders', [])
                          if str(x.get('num')) == str(num)), None)
                if not o or not _token_eq(str(b.get('t') or ''), o.get('token')):
                    return self._err(404, 'pedido não encontrado')
                # confere no Mercado Pago sem o intervalo de 8 s: nunca apagar
                # pedido pago. Se o webhook chegar junto, o lock decide quem vale.
                mp_verify(data, o, force=True)
                if o.get('paid'):
                    return self._err(409, 'pagamento já confirmado — fale com a loja')
                if int(o.get('status') or 1) >= 2:
                    return self._err(409, 'o pedido já entrou na produção')
                prods = {p['id']: p for p in data.get('products', [])}
                for it in o.get('items') or []:
                    p = prods.get(it.get('pid'))
                    if p and p.get('stock') is not None:
                        p['stock'] = int(p['stock']) + int(it.get('qty') or 0)
                # guarda um resumo do cancelado: se o Pix cair atrasado, o webhook
                # encontra o pedido e o devolve em vez de perder o pagamento
                stub = {k: o.get(k) for k in ('num', 'items', 'subtotal', 'discount', 'coupon',
                                              'fee', 'total', 'pay', 'token', 'pix', 'name',
                                              'phone', 'addr', 'cep', 'time', 'createdAt',
                                              'cashReceived', 'change')}
                stub['cancelledAt'] = int(time.time())
                data['cancelled_orders'] = ([stub] + (data.get('cancelled_orders') or []))[:50]
                data['orders'] = [x for x in data['orders'] if x is not o]
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        print('  Pedido %s cancelado pelo cliente' % num, flush=True)
        return self._json({'ok': True})

    def _admin_cancel(self, num, b):
        """Painel cancela o pedido: devolve estoque, avisa o cliente e tira da fila.

        Pedido entregue não dá para cancelar (o produto já saiu) — nesse caso o
        painel usa "Apagar", que só limpa a lista. Venda de balcão é a exceção:
        o operador pode corrigir um lançamento errado e receber o estoque de volta.
        O Pix em aberto é conferido no MP antes: pagamento que caiu não passa."""
        try:
            with state_tx():
                data = load()
                o = next((x for x in data.get('orders', [])
                          if str(x.get('num')) == str(num)), None)
                if not o:
                    return self._err(404, 'pedido não encontrado')
                st_now = int(o.get('status') or 1)
                is_pdv = o.get('channel') == 'pdv'
                mp_verify(data, o, force=True)   # nunca cancelar um Pix pago sem saber
                if not is_pdv and st_now >= 4:
                    return self._err(409, 'pedido já entregue — use Apagar para limpar a lista')
                reason = str(b.get('reason') or '').strip()[:200] or 'store'
                if not o.get('stockRestored'):
                    prods = {p['id']: p for p in data.get('products', [])}
                    for it in o.get('items') or []:
                        p = prods.get(it.get('pid'))
                        if p and p.get('stock') is not None:
                            p['stock'] = int(p['stock']) + int(it.get('qty') or 0)
                # resumo para o cliente (o app mostra "cancelado pela loja") e para o
                # webhook do Pix encontrar o pedido se o pagamento chegar atrasado
                stub = {k: o.get(k) for k in ('num', 'items', 'subtotal', 'discount', 'coupon',
                                              'fee', 'total', 'pay', 'token', 'pix', 'name',
                                              'phone', 'addr', 'cep', 'time', 'createdAt', 'paid',
                                              'cashReceived', 'change')}
                stub['cancelledAt'] = int(time.time())
                stub['cancelReason'] = 'store'
                stub['cancelNote'] = reason
                stub['stockRestored'] = True
                data['cancelled_orders'] = ([stub] + (data.get('cancelled_orders') or []))[:50]
                data['orders'] = [x for x in data['orders'] if x is not o]
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        _track_drop(data, num)
        _push_notify(data, o, 10)
        print('  Pedido %s cancelado no painel (%s)' % (num, reason), flush=True)
        return self._json({'ok': True, 'refund': bool(o.get('paid'))})

    def _create_pdv_sale(self, b):
        """venda de balcão: vale fora do horário, sem frete, já concluída"""
        items = b.get('items') or []
        if not isinstance(items, list) or not items:
            return self._err(400, 'venda sem itens')

        # A venda toda roda sob o lock do estado: numeração, baixa de estoque
        # e gravação precisam acontecer sobre o mesmo retrato do banco.
        # (O Pix do MP é chamado aqui dentro — venda de balcão é uma ação
        # interativa e rara, então segurar o lock é aceitável.)
        try:
            with state_tx():
                data = load()
                prods = {p['id']: p for p in data['products']}
                for bp in banner_products(data['store']):
                    prods.setdefault(bp['id'], bp)
                subtotal = 0.0
                clean = []

                for it in items:
                    pid = it.get('pid')
                    p = prods.get(pid)
                    if not p or p.get('active') is False:
                        return self._err(409, 'produto indisponível: %s' % pid)
                    try:
                        qty = max(1, min(50, int(it.get('qty') or 1)))
                    except (TypeError, ValueError):
                        return self._err(400, 'item inválido')
                    unit, sz, exs = item_price(p, data['store'], it.get('size'), it.get('extras'))
                    stock = p.get('stock')
                    if stock is not None and stock < qty:
                        return self._err(409, 'sem estoque: %s' % p['name'])
                    subtotal += unit * qty
                    clean.append({'pid': pid, 'name': p['name'], 'img': p.get('img', ''),
                                  'qty': qty, 'unit': unit,
                                  'size': sz['label'] if sz else None,
                                  'extras': [e['label'] for e in exs],
                                  'note': str(it.get('note') or '')[:200]})

                try:
                    disc = max(0.0, float(b.get('discount') or 0))
                except (TypeError, ValueError):
                    return self._err(400, 'desconto inválido')
                if b.get('discountType') == 'pct':
                    disc = subtotal * min(100.0, disc) / 100.0
                disc = min(subtotal, round(disc, 2))
                total = round(subtotal - disc, 2)
                pay = str(b.get('pay') or 'cash')[:20]

                # Dinheiro: o operador digita quanto o cliente entregou e o painel
                # mostra o troco. O servidor confere antes de fechar a venda.
                received = None
                if pay == 'cash':
                    raw = b.get('received')
                    if raw not in (None, ''):
                        try:
                            received = round(float(raw), 2)
                        except (TypeError, ValueError):
                            return self._err(400, 'valor recebido inválido')
                        if received < total:
                            return self._err(409, 'valor recebido (R$ %.2f) menor que o total' % total)
                        if received > 1000000:
                            return self._err(400, 'valor recebido fora do limite')
                change = round(received - total, 2) if received is not None else 0.0

                nums = [int(o.get('num', 0)) for o in data['orders'] if str(o.get('num', '')).isdigit()]
                num = (max(nums) + 1) if nums else 1001

                order = {
                    'num': str(num),
                    'items': clean,
                    'subtotal': round(subtotal, 2),
                    'discount': round(disc, 2),
                    'fee': 0.0,
                    'total': total,
                    'cashReceived': received,
                    'change': change,
                    'pay': pay,
                    'name': str(b.get('name') or 'Balcão')[:60],
                    'phone': '',
                    'token': uuid.uuid4().hex[:16],
                    'mtoken': '',
                    'cep': '',
                    'km': None,
                    'feeSource': 'pdv',
                    'destLat': None,
                    'destLon': None,
                    'addr': 'Balcão',
                    'time': time.strftime('%H:%M'),
                    'createdAt': int(time.time()),
                    'status': 4 if pay != 'pix' else 1,
                    'paid': pay != 'pix',
                    'channel': 'pdv',
                    'note': str(b.get('note') or '')[:200]
                }
                if pay != 'pix':
                    order['paidVia'] = 'pdv'
                else:
                    # QR do Mercado Pago: a venda só fecha quando o pagamento cai.
                    # Sem MP configurado é melhor recusar do que registrar fiado.
                    pix = mp_pix(data, order, self._base_url())
                    if not pix:
                        return self._err(409, 'Pix indisponível agora (Mercado Pago não configurado). '
                                              'Use cartão ou dinheiro.')
                    order['pix'] = pix

                for it in clean:
                    p = prods[it['pid']]
                    if p.get('stock') is not None:
                        p['stock'] = max(0, p['stock'] - it['qty'])

                data['orders'].insert(0, order)
                data['orders'] = data['orders'][:300]
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        return self._json({'ok': True, 'order': order})

    def _pdv_find(self, data, num):
        return next((x for x in data.get('orders', [])
                     if str(x.get('num')) == str(num) and x.get('channel') == 'pdv'), None)

    def _pdv_info(self, num, query):
        """Painel consulta a venda de balcão enquanto o QR está na tela."""
        data = load()
        o = self._pdv_find(data, num)
        if not o:
            return self._err(404, 'venda não encontrada')
        mp_verify(data, o)          # throttle de 8 s; o webhook também confirma
        out = {'ok': True, 'paid': bool(o.get('paid')),
               'status': int(o.get('status') or 1)}
        if (query.get('qr') or [''])[0] == '1':
            out['order'] = o    # inclui o QR em base64, só para o painel autenticado
        return self._json(out)

    def _pdv_mark_paid(self, num):
        """Operador viu o Pix cair antes do webhook: confirma na mão."""
        try:
            with state_tx():
                data = load()
                o = self._pdv_find(data, num)
                if not o:
                    return self._err(404, 'venda não encontrada')
                if not o.get('paid'):
                    o['paid'] = True
                    o['paidAt'] = int(time.time())
                    o['paidVia'] = 'manual'
                    o['status'] = 4
                    save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        print('  Venda %s: Pix confirmado pelo painel' % num, flush=True)
        return self._json({'ok': True, 'order': o})

    def _pdv_cancel(self, num):
        """Desistiu do Pix no balcão: devolve o estoque e apaga a venda."""
        try:
            with state_tx():
                data = load()
                o = self._pdv_find(data, num)
                if not o:
                    return self._err(404, 'venda não encontrada')
                mp_verify(data, o, force=True)   # nunca apagar venda paga
                if o.get('paid'):
                    return self._err(409, 'o Pix já foi pago — não dá para cancelar')
                prods = {p['id']: p for p in data.get('products', [])}
                for it in o.get('items') or []:
                    p = prods.get(it.get('pid'))
                    if p and p.get('stock') is not None:
                        p['stock'] = int(p['stock']) + int(it.get('qty') or 0)
                data['orders'] = [x for x in data['orders'] if x is not o]
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        print('  Venda %s cancelada no balcão' % num, flush=True)
        return self._json({'ok': True})

    # ---------- motoboy ----------

    def _motoboy_order(self, b):
        """Valida o link do pedido (t) ou o token do entregador (m).

        Retorna (pedido, data) ou None (já respondeu). Com `m` o pedido só é
        servido se estiver atribuído àquele entregador — exato.
        """
        num = str(b.get('num') or '')
        if not rate_ok('mb:%s' % num[:12], 60):
            self._err(429, 'muitos envios, aguarde um minuto')
            return None
        data = load()
        o = next((x for x in data.get('orders', []) if str(x.get('num')) == num), None)
        if o and _token_eq(b.get('t'), o.get('mtoken')):
            return o, data
        c = _courier_by_token(data, b.get('m'))
        if (o and c and isinstance(o.get('courier'), dict)
                and o['courier'].get('id') == c.get('id')):
            return o, data
        self._err(404, 'link inválido ou expirado')
        return None

    def _motoboy_location(self, b):
        got = self._motoboy_order(b)
        if not got:
            return
        o, data = got
        num = str(o.get('num'))
        if int(o.get('status') or 1) != 3:
            return self._json({'error': 'entrega não está em andamento',
                               'status': o.get('status') or 1}, 409)
        try:
            lat, lon = float(b.get('lat')), float(b.get('lon'))
        except (TypeError, ValueError):
            return self._err(400, 'posição inválida')
        if not _inside_brazil(lat, lon):
            return self._err(400, 'posição inválida')

        def clamp(v, lo, hi):
            try:
                return max(lo, min(hi, float(v)))
            except (TypeError, ValueError):
                return None

        acc = clamp(b.get('acc'), 0, 5000)
        speed = clamp(b.get('speed'), 0, 90)
        heading = clamp(b.get('heading'), 0, 360)
        if heading is not None:
            heading = int(round(heading)) % 360

        now = int(time.time())
        track = _track_all()
        ent = _track_ent(track, num, True)
        ent['courier'] = {'lat': round(lat, 5), 'lon': round(lon, 5),
                          'heading': heading,
                          'speed': round(speed, 1) if speed is not None else None,
                          'acc': int(round(acc)) if acc is not None else None,
                          'updatedAt': now}
        idx = int(ent.get('idx') or 0)
        route = ent.get('route') or {}
        coords = route.get('coords') or []
        if coords:
            idx = nearest_on_route(coords, lat, lon, idx)
            ent['idx'] = idx
        ent['updatedAt'] = now
        _track_save(track, data)
        if o.get('mode') != 'pickup':
            with _near_lock:
                _near_acts[num] = now   # mantém a varredura do aviso ativa
        n = len(coords) - 1
        return self._json({'ok': True, 'updatedAt': now, 'idx': idx,
                           'progress': round(idx / float(n), 4) if n > 0 else 0})

    def _motoboy_status(self, b):
        got = self._motoboy_order(b)
        if not got:
            return
        o, data = got
        num = str(o.get('num'))
        try:
            want = int(b.get('status'))
        except (TypeError, ValueError):
            return self._err(400, 'status inválido')
        if want not in (3, 4):
            return self._err(400, 'status inválido')
        try:
            with state_tx():
                data = load()
                o = next((x for x in data.get('orders', [])
                          if str(x.get('num')) == num), None)
                if not o:
                    return self._err(404, 'link inválido ou expirado')
                cur = int(o.get('status') or 1)
                if want < cur:
                    return self._err(409, 'o pedido já está em outra etapa')
                if want == cur:
                    return self._json({'ok': True, 'order': public_order(o, hide_code=True)})

                # entregar exige o código que o cliente recebeu (WhatsApp + acompanhamento)
                if want == 4 and o.get('mode') != 'pickup' and o.get('deliveryCode'):
                    if not rate_ok('mbcode:%s' % num[:12], 10):
                        return self._err(429, 'muitas tentativas de código — aguarde um minuto')
                    if not hmac.compare_digest(str(b.get('code') or '').strip(),
                                               str(o.get('deliveryCode'))):
                        return self._err(400, 'código de entrega incorreto')

                o['status'] = want
                if want == 3:
                    ensure_delivery_code(o)
                    o['deliveryAt'] = int(time.time())   # a ponte usa para casar respostas do cliente
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        _push_notify(data, o, want)       # avisa o cliente (a caminho / entregue)
        _wa_notify(o, want, thanks=True)  # entregador confirmou — manda o agradecimento
        now = int(time.time())
        track = _track_all()
        ent = _track_ent(track, num, True)
        ent['updatedAt'] = now
        if want == 3:
            ent['startedAt'] = ent.get('startedAt') or now
            origin, dest = store_origin_any(data), order_dest(o)
            if origin and dest:
                ensure_route(track, num, origin, dest)
        else:
            ent['deliveredAt'] = now
            ent.pop('courier', None)   # posição some ao entregar
            ent.pop('idx', None)
        _track_save(track, data)
        return self._json({'ok': True, 'order': public_order(o, hide_code=True)})

    def _motoboy_arrived(self, b):
        """Botão 'Cheguei': avisa o cliente uma única vez (push 12 + WhatsApp)."""
        got = self._motoboy_order(b)
        if not got:
            return
        o, _data = got
        num = str(o.get('num'))
        if int(o.get('status') or 1) != 3:
            return self._err(409, 'a entrega não está em andamento')
        if o.get('mode') == 'pickup':
            return self._err(409, 'retirada no balcão não tem aviso de chegada')
        with LOCK:
            fresh = load()
            f = next((x for x in (fresh.get('orders') or [])
                      if str(x.get('num')) == num), None)
            if not f or int(f.get('status') or 1) != 3:
                return self._err(409, 'a entrega não está em andamento')
            if f.get('arrivedAt'):
                return self._json({'ok': True, 'already': True,
                                   'arrivedAt': int(f.get('arrivedAt') or 0)})
            now = int(time.time())
            f['arrivedAt'] = now
            save(fresh)
        _push_notify(fresh, f, 12)        # popup no app / notificação com app fechado
        _wa_arrived(f, fresh)             # WhatsApp "seu bolo chegou"
        return self._json({'ok': True, 'arrivedAt': now})

    def _motoboy_chat_send(self, b):
        """Motoboy escreve no painel → bolha no pedido + WhatsApp do cliente."""
        got = self._motoboy_order(b)
        if not got:
            return
        o, _data = got
        num = str(o.get('num'))
        if int(o.get('status') or 1) != 3:
            return self._err(409, 'a entrega não está em andamento')
        text = str(b.get('text') or '').strip()
        if not text:
            return self._err(400, 'mensagem vazia')
        text = text[:500]
        phone = str(o.get('phone') or '').replace(' ', '')
        if not phone:
            return self._err(400, 'pedido sem telefone para WhatsApp')
        now_ms = int(time.time() * 1000)
        mid = '%d-%s' % (now_ms, secrets.token_hex(4))
        entry = {'from': 'mb', 'text': text, 'at': now_ms, 'mid': mid}
        if not _chat_append(num, entry):
            return self._err(409, 'a entrega não está em andamento')
        wa = 'off'
        if WA_URL and WA_TOKEN:
            # mesmo /send da ponte: ganha fila offline e dedupe por "chat:<mid>"
            code, _raw = _wa_http('POST', '/send', {
                'phone': phone, 'text': text, 'num': num,
                'status': 'chat:' + mid}, timeout=8)
            wa = 'ok' if code == 200 else 'fail'
            if code != 200:
                print('  wa: chat do pedido %s não saiu (%s)'
                      % (num, code or 'sem resposta'), flush=True)
        return self._json({'ok': True, 'mid': mid, 'at': now_ms,
                           'sent': wa == 'ok', 'wa': wa})

    def _motoboy_chat_since(self, query):
        """Bolhas novas para o painel (poll de 5 s durante a entrega)."""
        got = self._motoboy_order({
            'num': unquote((query.get('num') or [''])[0]),
            't': (query.get('t') or [''])[0],
            'm': (query.get('m') or [''])[0]})
        if not got:
            return
        o, _data = got
        try:
            since = int((query.get('since') or ['0'])[0])
        except (TypeError, ValueError):
            since = 0
        chat = [c for c in (o.get('chat') or [])
                if int(c.get('at') or 0) >= since]
        return self._json({'ok': True, 'chat': chat[-150:],
                           'status': int(o.get('status') or 1),
                           'arrivedAt': int(o.get('arrivedAt') or 0)})

    def _courier_orders(self, data, m):
        """Pedidos do entregador: os em andamento + até 3 entregues hoje."""
        if not rate_ok('cord:%s' % str(m or '')[:16], 120):
            return self._err(429, 'muitas consultas, aguarde um minuto')
        c = _courier_by_token(data, m)
        if not c:
            return self._err(404, 'link inválido ou expirado')
        day0 = _day_start_epoch()
        live, done = [], []
        for o in (data.get('orders') or []):
            asg = o.get('courier') if isinstance(o.get('courier'), dict) else None
            if not asg or asg.get('id') != c.get('id'):
                continue
            st = int(o.get('status') or 1)
            item = public_order(o, hide_code=True)
            item.update({'phone': o.get('phone'),
                         'arrivedAt': int(o.get('arrivedAt') or 0),
                         'courierCalls': int(o.get('courierCalls') or 0)})
            if st < 4:
                live.append(item)
            elif int(o.get('deliveredAt') or 0) >= day0 and len(done) < 3:
                done.append(item)
        live.sort(key=lambda x: -int(x.get('createdAt') or 0))
        done.sort(key=lambda x: -int(x.get('createdAt') or 0))
        return self._json({'ok': True, 'courier': {'name': c.get('name')},
                           'store': str((data.get('store') or {}).get('name') or '')[:80],
                           'orders': live + done})

    def _courier_add(self, b):
        name = str(b.get('name') or '').strip()[:40]
        phone = re.sub(r'\D', '', str(b.get('phone') or ''))
        if len(name) < 2:
            return self._err(400, 'informe o nome do entregador')
        if not 10 <= len(phone) <= 13:
            return self._err(400, 'telefone inválido — use DDD + número')
        try:
            with state_tx():
                data = load()
                if any(re.sub(r'\D', '', str(c.get('phone') or '')) == phone
                       for c in (data.get('couriers') or []) if isinstance(c, dict)):
                    return self._json({'error': 'esse telefone já está cadastrado'}, 409)
                c = {'id': uuid.uuid4().hex[:8], 'name': name, 'phone': phone,
                     'token': uuid.uuid4().hex, 'active': True,
                     'addedAt': int(time.time()), 'push_subs': []}
                data.setdefault('couriers', []).append(c)
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        return self._json({'ok': True, 'courier': _courier_view(c)}, 201)

    def _courier_update(self, cid, b):
        name = str(b.get('name') or '').strip()[:40]
        phone = b.get('phone')
        try:
            with state_tx():
                data = load()
                c = next((x for x in (data.get('couriers') or [])
                          if isinstance(x, dict) and x.get('id') == cid), None)
                if not c:
                    return self._err(404, 'entregador não encontrado')
                if 'name' in b:
                    if len(name) < 2:
                        return self._err(400, 'informe o nome do entregador')
                    c['name'] = name
                if phone is not None:
                    ph = re.sub(r'\D', '', str(phone))
                    if not 10 <= len(ph) <= 13:
                        return self._err(400, 'telefone inválido — use DDD + número')
                    if any(x is not c and re.sub(r'\D', '', str(x.get('phone') or '')) == ph
                           for x in (data.get('couriers') or []) if isinstance(x, dict)):
                        return self._json({'error': 'esse telefone já está cadastrado'}, 409)
                    c['phone'] = ph
                if 'active' in b:
                    c['active'] = bool(b.get('active'))
                if b.get('rotate'):
                    c['token'] = uuid.uuid4().hex     # o link antigo deixa de valer
                    c['push_subs'] = []               # inscrições antigas ficam órfãs
                save(data)
                view = _courier_view(c)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        return self._json({'ok': True, 'courier': view})

    def _courier_delete(self, cid, query):
        force = str((query.get('force') or [''])[0]).lower() in ('1', 'true', 'sim')
        try:
            with state_tx():
                data = load()
                c = next((x for x in (data.get('couriers') or [])
                          if isinstance(x, dict) and x.get('id') == cid), None)
                if not c:
                    return self._err(404, 'entregador não encontrado')
                active = [str(o.get('num')) for o in (data.get('orders') or [])
                          if int(o.get('status') or 1) < 4
                          and isinstance(o.get('courier'), dict)
                          and o['courier'].get('id') == cid]
                if active and not force:
                    return self._json({'error': 'há pedidos em andamento com este entregador',
                                       'activeOrders': active}, 409)
                if force:
                    for o in (data.get('orders') or []):
                        if (isinstance(o.get('courier'), dict)
                                and o['courier'].get('id') == cid):
                            o.pop('courier', None)    # o link do pedido (t) segue valendo
                data['couriers'] = [x for x in (data.get('couriers') or []) if x is not c]
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        return self._json({'ok': True})

    def _courier_config(self, b):
        on = bool(b.get('on'))
        try:
            with state_tx():
                data = load()
                cfg = data.get('courier_cfg') if isinstance(data.get('courier_cfg'), dict) else {}
                cfg['on'] = on
                data['courier_cfg'] = cfg
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        return self._json({'ok': True, 'on': on})

    def _call_courier(self, num, b):
        """Atribui o pedido ao entregador e avisa (sem mudar o status)."""
        if not rate_ok('call:%s' % num[:12], 10):
            return self._err(429, 'muitos chamados seguidos — aguarde um minuto')
        cid = str(b.get('courierId') or '').strip()
        try:
            with state_tx():
                data = load()
                o = next((x for x in (data.get('orders') or [])
                          if str(x.get('num')) == num), None)
                if not o:
                    return self._err(404, 'pedido não encontrado')
                if o.get('mode') == 'pickup':
                    return self._err(409, 'retirada no balcão não tem motoboy')
                if int(o.get('status') or 1) >= 4:
                    return self._err(409, 'pedido já entregue')
                c = next((x for x in (data.get('couriers') or [])
                          if isinstance(x, dict) and x.get('id') == cid), None)
                if not c:
                    return self._err(404, 'entregador não encontrado')
                if not c.get('active', True):
                    return self._err(409, 'entregador desativado')
                o['courier'] = {'id': c.get('id'), 'name': c.get('name'),
                                'phone': c.get('phone')}
                o['courierAt'] = int(time.time())
                o['courierCalls'] = int(o.get('courierCalls') or 0) + 1
                save(data)
        except TimeoutError:
            return self._err(503, 'loja ocupada agora — tente de novo em instantes')
        notified = _push_notify_courier(data, c, o)
        return self._json({'ok': True, 'courier': _courier_view(c),
                           'notified': notified, 'waUrl': _courier_wa_url(c, o)})

    def _courier_push_subscribe(self, m):
        """Web Push do entregador (fora do APK); o app Android usa o serviço."""
        if _webpush is None:
            return self._err(503, 'avisos indisponíveis nesta versão')
        if not rate_ok('csub:%s' % self._ip(), 20):
            return self._err(429, 'muitas inscrições, aguarde um minuto')
        sub = _clean_sub(self._body())
        if not sub:
            return self._err(400, 'inscrição inválida')
        with LOCK:
            data = load()
            c = _courier_by_token(data, m)
            if not c:
                return self._err(404, 'link inválido ou expirado')
            subs = [s for s in (c.get('push_subs') or [])
                    if s.get('endpoint') != sub['endpoint']]
            sub['addedAt'] = int(time.time())
            subs.append(sub)
            c['push_subs'] = subs[-_COURIER_PUSH_MAX:]
            save(data)
            count = len(c['push_subs'])
        return self._json({'ok': True, 'subscribers': count})

    def _wa_delivery(self, query):
        """A ponte pergunta: este telefone tem uma entrega em andamento?"""
        given = str(self.headers.get('X-Wa-Token') or '')
        if not WA_TOKEN or not hmac.compare_digest(given, WA_TOKEN):
            return self._err(401, 'não autorizado')
        o = _active_delivery(load(), (query.get('phone') or [''])[0])
        if not o:
            return self._json({'ok': True, 'active': False})
        return self._json({'ok': True, 'active': True,
                           'num': str(o.get('num'))})

    def _wa_chat_incoming(self, b):
        """Resposta do cliente recebida pela ponte durante uma entrega."""
        given = str(self.headers.get('X-Wa-Token') or '')
        if not WA_TOKEN or not hmac.compare_digest(given, WA_TOKEN):
            return self._err(401, 'não autorizado')
        phone = _phone_digits(b.get('phone'))
        text = str(b.get('text') or '').strip()
        mid = str(b.get('mid') or '')[:120]
        num = str(b.get('num') or '')
        if len(phone) < 8 or not text:
            return self._json({'ok': True, 'active': False})
        data = load()
        o = None
        if num:
            o = next((x for x in (data.get('orders') or [])
                      if str(x.get('num')) == num), None)
        if o is None:
            o = _active_delivery(data, phone)
        if (not o or int(o.get('status') or 1) != 3
                or o.get('mode') == 'pickup' or not _phone_same(o.get('phone'), phone)):
            return self._json({'ok': True, 'active': False})
        entry = {'from': 'cl', 'text': text[:2000],
                 'at': int(time.time() * 1000),
                 'mid': mid or ('cl-%d' % int(time.time() * 1000))}
        if not _chat_append(str(o.get('num')), entry, dedupe=entry['mid']):
            return self._json({'ok': True, 'active': False})
        return self._json({'ok': True, 'active': True, 'num': str(o.get('num'))})


def main():
    if DB_MODE:
        db_init()
    else:
        if not os.path.exists(DATA_PATH):
            save(DEFAULT)
        os.makedirs(UPLOAD_DIR, exist_ok=True)

    if WA_URL and WA_TOKEN:
        threading.Thread(target=_wa_sync_cfg, daemon=True).start()
    if NEAR_ALERT:
        threading.Thread(target=_near_watcher, daemon=True).start()

    srv = ThreadingHTTPServer(('0.0.0.0', PORT), Handler)
    print('')
    print('  🍰  Delícias do Aleff')
    print('  App ....... http://localhost:%d/' % PORT)
    print('  Painel .... http://localhost:%d/painel' % PORT)
    try:
        _stored = current_pin_hash()
    except Exception:
        _stored = ''
    if not DB_MODE and _stored.startswith('plain:'):
        _pin_msg = '%s (inicial — troque no painel)' % _stored[6:]
    else:
        _pin_msg = 'definido no painel (hash no banco)'
    print('  PIN ....... %s' % _pin_msg)
    print('  Dados ..... %s' % ('Neon/Postgres' if DB_MODE else DATA_PATH))
    print('')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\n  encerrado')


if __name__ == '__main__':
    main()
