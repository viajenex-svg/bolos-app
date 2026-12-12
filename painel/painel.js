/* Painel Delícias do Aleff — admin */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var PIN_KEY = 'sc-admin-pin';
  var TAB_KEY = 'sc-admin-tab';
  var pin = localStorage.getItem(PIN_KEY) || '';

  /* tema claro/escuro (o theme.js já aplicou antes da página pintar) */
  (function () {
    var btn = $('#themeToggle');
    var ico = $('#themeIco');
    var txt = $('#themeTxt');
    function sync() {
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (ico) ico.textContent = dark ? '☀️' : '🌙';
      if (txt) txt.textContent = dark ? 'Claro' : 'Escuro';
      if (btn) btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    }
    if (btn && window.PainelTheme) {
      btn.addEventListener('click', function () {
        window.PainelTheme.toggle();
        sync();
      });
    }
    sync();
  })();

  var state = { store: {}, products: [], orders: [], mp: {}, couriers: [], courierOn: false };
  /* ponto exato da loja marcado no mapa (aba Loja) */
  var stOriginMap = null, stOriginMarker = null;
  var stOriginLat = null, stOriginLon = null, stOriginCepLoaded = '';
  var editing = null;          // id do produto em edição, 'new' ou null
  var editingImg = '';
  var activeTab = 'inicio';
  var pollTimer = null;
  var stockTimers = {};
  var cashPeriod = 'today';
  var cashLog = [];            // sangrias e fechamentos (histórico do caixa)
  var ordFilter = 'all';       // filtro por etapa na aba Pedidos
  var ordQuery = '';           // busca por número, nome, telefone ou endereço

  /* aviso de pedido novo (som + título + push) */
  var knownOrderNums = null;
  var ordersSeen = false;
  var panelPushActive = false;
  var pushBtnBusy = false;
  var titleTimer = null;
  var TITLE_BASE = 'Painel — Delícias do Aleff · Bolos';

  var DEFAULT_CATS = [
    { id: 'bolos', label: 'Bolos', short: '' },
    { id: 'fatias', label: 'Fatias', short: '' },
    { id: 'tortas', label: 'Tortas', short: '' },
    { id: 'doces', label: 'Docinhos', short: 'Doces' },
    { id: 'kits', label: 'Kits festa', short: 'Kits' },
    { id: 'bebidas', label: 'Bebidas', short: '' }
  ];
  var catsDirty = false;

  /* ícones das categorias — todos têm PNG 3D em icons/cats (Fluent Emoji, MIT) */
  var CAT_ICON_GROUPS = [
    { label: 'Bolos e tortas', icons: ['extra:bolo-aniversario', 'extra:bolo-amarelo', 'extra:bolo-pistache',
                                       'extra:bolo-pistache-2', 'extra:torta-frutas', 'extra:cupcakes',
                                       'extra:cupcake-festa'] },
    { label: 'Doces e pães', icons: ['extra:chocolate', 'extra:biscoitos', 'extra:pao-queijo',
                                     'extra:paes', 'extra:stroopwafel'] },
    { label: 'Salgados e lanches', icons: ['extra:lanche-suco', 'extra:sanduiche', 'extra:batata-frita',
                                           'extra:batata-frita-2', 'extra:hamburguer', 'extra:frango-frito',
                                           'extra:avocado-toast', 'extra:sushi'] },
    { label: 'Combos e bebidas', icons: ['extra:combo-trio', 'extra:frappe'] },
    { label: 'Festa e kits', icons: ['extra:kit-presente', 'extra:kit-festa', 'extra:festa'] },
    { label: 'Atalhos antigos', icons: ['🍽️', '🎂', '🍰', '🥧', '🍫', '🍬', '🎁', '🥳', '🥤'] }
  ];

  var CAT_ICON_NAMES = {
    '🍽️': 'Tudo', '🎂': 'Bolo de aniversário', '🍰': 'Fatia de bolo', '🥧': 'Torta',
    '🍫': 'Chocolate', '🍬': 'Doce', '🎁': 'Presente / kit', '🥳': 'Festa', '🥤': 'Bebida',
    'extra:bolo-aniversario': 'Bolo de aniversário', 'extra:bolo-amarelo': 'Bolo amarelo',
    'extra:bolo-pistache': 'Bolo de pistache', 'extra:bolo-pistache-2': 'Bolo de pistache II',
    'extra:torta-frutas': 'Torta de frutas', 'extra:cupcakes': 'Cupcakes',
    'extra:cupcake-festa': 'Cupcake de festa', 'extra:chocolate': 'Chocolate',
    'extra:biscoitos': 'Biscoitos', 'extra:pao-queijo': 'Pão de queijo', 'extra:paes': 'Pães',
    'extra:stroopwafel': 'Stroopwafel', 'extra:lanche-suco': 'Lanche com suco',
    'extra:sanduiche': 'Sanduíche', 'extra:batata-frita': 'Batata frita',
    'extra:batata-frita-2': 'Batata frita II', 'extra:hamburguer': 'Hambúrguer',
    'extra:frango-frito': 'Frango frito', 'extra:avocado-toast': 'Torrada com abacate',
    'extra:sushi': 'Sushi', 'extra:combo-trio': 'Combo trio', 'extra:frappe': 'Frappé',
    'extra:kit-presente': 'Kit presente', 'extra:kit-festa': 'Kit festa', 'extra:festa': 'Festa'
  };

  /* imagem de cada valor: extra:* usa o próprio nome do arquivo; atalhos em emoji
     viram a mesma imagem que o app mostra */
  var CAT_ICON_EMOJI_FILE = {
    '🍽️': 'combo-trio', '🎂': 'bolo-aniversario', '🍰': 'bolo-amarelo', '🥧': 'torta-frutas',
    '🍫': 'chocolate', '🍬': 'chocolate', '🎁': 'kit-presente', '🥳': 'combo-trio', '🥤': 'frappe'
  };

  function catIconUrl(v) {
    var name = v && v.indexOf('extra:') === 0 ? v.slice(6) : CAT_ICON_EMOJI_FILE[v];
    return name ? '/icons/cats/' + name + '.webp?v=icone20261212b' : '';
  }

  function catIconBtnInner(v) {
    var url = catIconUrl(v);
    if (url) return '<img src="' + url + '" alt="">';
    return v ? '<span class="cat-ico-emoji">' + esc(v) + '</span>' : '<span class="cat-ico-empty">＋</span>';
  }

  function rowsCats() {
    return $$('#catList .cat-row').map(function (row) {
      return {
        id: row.getAttribute('data-id') || '',
        label: $('.cat-name', row).value.trim(),
        short: $('.cat-short', row).value.trim(),
        icon: $('.cat-emoji', row).value
      };
    });
  }

  function catList() {
    if (catsDirty) return rowsCats().filter(function (c) { return c.label; });
    var c = state.store.categories;
    return Array.isArray(c) ? c : DEFAULT_CATS.slice();
  }

  function catMap() {
    var out = {};
    catList().forEach(function (c) { out[c.id] = c.label; });
    return out;
  }
  var STATUS = ['Recebido', 'No forno', 'A caminho', 'Entregue'];
  var STATUS_PICKUP = ['Recebido', 'No forno', 'Pronta', 'Retirado'];
  var PAY = { pix: 'Pix', card: 'Cartão', cash: 'Dinheiro' };

  // ---------------------------------------------------------------- util

  function money(v) {
    return 'R$ ' + (Number(v) || 0).toFixed(2).replace('.', ',');
  }

  /* 'YYYY-MM-DD HH:MM' → 'dd/mm HH:MM' */
  function fmtSched(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(v || ''));
    return m ? m[3] + '/' + m[2] + ' ' + m[4] + ':' + m[5] : (v || '');
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function imgSrc(path) {
    if (!path) return '';
    if (/^(https?:)?\/\//.test(path) || path.charAt(0) === '/') return path;
    return '/' + path;
  }

  function toast(msg) {
    var t = $('#toastP');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'X-Pin': pin };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var e = new Error(d.error || ('erro ' + r.status));
          e.status = r.status;
          e.body = d;
          throw e;
        }
        return d;
      });
    });
  }

  // ---------------------------------------------------------------- aviso de pedido novo

  /* iOS/Safari só libera áudio dentro de um toque: destrava no 1º gesto */
  var panelAC = null;
  function unlockPanelAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!panelAC) panelAC = new AC();
      if (panelAC.state === 'suspended') panelAC.resume();
    } catch (e) { /* sem áudio */ }
  }
  ['touchstart', 'pointerdown', 'keydown', 'click'].forEach(function (ev) {
    document.addEventListener(ev, unlockPanelAudio, { once: true, passive: true });
  });

  function chirpPanel() {
    /* mesmo ding-dong duplo do app do cliente */
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!panelAC) panelAC = new AC();
      var ac = panelAC;
      if (ac.state === 'suspended') ac.resume();
      var notes = [[0, 784], [0.5, 659], [1.15, 784], [1.65, 659]];
      notes.forEach(function (n) {
        var t = ac.currentTime + n[0];
        [1, 2.02].forEach(function (mult, h) {
          var o = ac.createOscillator();
          var g = ac.createGain();
          o.type = 'sine';
          o.frequency.value = n[1] * mult;
          var peak = h ? 0.05 : 0.24;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(peak, t + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
          o.connect(g);
          g.connect(ac.destination);
          o.start(t);
          o.stop(t + 0.95);
        });
      });
    } catch (e) { /* sem áudio: só vibra */ }
  }

  function flashTitle(n) {
    clearInterval(titleTimer);
    var on = false;
    titleTimer = setInterval(function () {
      document.title = on ? TITLE_BASE : '(' + n + ') Novo pedido!';
      on = !on;
    }, 1000);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && titleTimer) {
      clearInterval(titleTimer);
      titleTimer = null;
      document.title = TITLE_BASE;
    }
  });

  /* compara a lista com a anterior; devolve os pedidos que não existiam */
  function syncOrders(list) {
    var nums = {};
    (list || []).forEach(function (o) { nums[String(o.num)] = true; });
    var fresh = [];
    if (ordersSeen) {
      fresh = (list || []).filter(function (o) { return !knownOrderNums[String(o.num)]; });
    }
    knownOrderNums = nums;
    ordersSeen = true;
    return fresh;
  }

  /* Pix em aberto de pedido online: seção própria, longe da fila de produção */
  function pixPending(o) {
    return !!(o.pix && !o.paid && o.channel !== 'pdv' && Number(o.status) < 4);
  }

  function alertNewOrders(fresh) {
    if (!fresh.length) return;
    var ready = fresh.filter(function (o) { return !pixPending(o); });
    if (!ready.length) {
      /* só Pix pendente: avisa de leve — sem sino, vibração nem título piscando */
      var p = fresh[0];
      toast('⏳ Pix pendente #' + p.num +
            (fresh.length > 1 ? ' (+' + (fresh.length - 1) + ')' : '') +
            ' — aguardando pagamento');
      return;
    }
    chirpPanel();
    if (navigator.vibrate) navigator.vibrate([180, 90, 180]);
    var first = ready[0];
    var extra = ready.length > 1 ? ' (+' + (ready.length - 1) + ')' : '';
    toast('Novo pedido #' + first.num + extra + ' 🧾');
    flashTitle(ready.length);
    /* sem push inscrito, avisa pela própria página quando ela está em segundo plano */
    if (!panelPushActive && document.hidden &&
        'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification('Novo pedido #' + first.num, {
          body: 'Abra o painel para ver os detalhes.',
          icon: '/icons/icon-192.png',
          tag: 'admin-order-' + first.num
        });
      } catch (e) { /* sem aviso do sistema */ }
    }
  }

  // ---------------------------------------------------------------- push do painel

  function panelIsIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent); }
  function panelStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
           navigator.standalone === true;
  }
  function panelPushSupported() {
    return ('Notification' in window) && ('serviceWorker' in navigator) &&
           ('PushManager' in window) && window.isSecureContext;
  }
  function b64ToBytes(b64) {
    var s = String(b64).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var raw = atob(s);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function panelPushKey() {
    return fetch('/api/push/key', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { return j && j.key; });
  }
  function subscribePanelPush() {
    return panelPushKey().then(function (key) {
      if (!key) throw new Error('sem-chave');
      return navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .then(function () { return navigator.serviceWorker.ready; })
        .then(function (reg) {
          var want = b64ToBytes(key);
          function same(sub) {
            try {
              var cur = sub.options && sub.options.applicationServerKey;
              if (!cur) return false;
              var a = new Uint8Array(cur);
              if (a.length !== want.length) return false;
              for (var i = 0; i < a.length; i++) if (a[i] !== want[i]) return false;
              return true;
            } catch (e) { return false; }
          }
          function subNow() {
            return reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: want
            });
          }
          return reg.pushManager.getSubscription().then(function (sub) {
            if (sub && same(sub)) return sub;
            if (!sub) return subNow();
            /* inscrição antiga com outra chave VAPID: troca */
            return sub.unsubscribe().then(subNow).catch(subNow);
          });
        });
    }).then(function (sub) {
      return api('/api/admin/push', {
        method: 'POST',
        body: sub.toJSON ? sub.toJSON() : sub
      });
    }).then(function () {
      panelPushActive = true;
      var btn = $('#pushAdminBtn');
      if (btn) { btn.textContent = 'Avisos ativados ✓'; btn.disabled = true; }
      return true;
    });
  }
  function initPanelPush() {
    var btn = $('#pushAdminBtn');
    if (!btn) return;
    if (!panelPushSupported()) { btn.hidden = true; return; }
    btn.hidden = false;
    if (panelIsIOS() && !panelStandalone()) {
      btn.textContent = '🔔 Avisar no iPhone';
      btn.onclick = function () { toast('No iPhone, adicione o painel à Tela de Início para ativar'); };
      return;
    }
    if (Notification.permission === 'granted') {
      btn.textContent = 'Avisos ativados ✓';
      btn.disabled = true;
      subscribePanelPush().catch(function () { /* tenta de novo no botão */ btn.disabled = false; });
      return;
    }
    if (Notification.permission === 'denied') {
      btn.textContent = 'Avisos bloqueados';
      btn.onclick = function () { toast('Libere as notificações nas configurações do site'); };
      return;
    }
    btn.textContent = '🔔 Avisar de novos pedidos';
    btn.onclick = function () {
      if (pushBtnBusy) return;
      pushBtnBusy = true;
      btn.disabled = true;
      btn.textContent = 'Ativando…';
      Notification.requestPermission().then(function (perm) {
        if (perm !== 'granted') throw new Error('permissao');
        return subscribePanelPush();
      }).then(function () {
        toast('Pronto! Vamos avisar de cada pedido novo 🔔');
      }).catch(function (e) {
        btn.disabled = false;
        btn.textContent = '🔔 Avisar de novos pedidos';
        if (e && e.message === 'permissao') toast('Sem permissão de notificação 😕');
        else toast('Não foi possível ativar os avisos agora');
      }).then(function () { pushBtnBusy = false; });
    };
  }

  // ---------------------------------------------------------------- login

  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var val = $('#pinInput').value.trim();
    if (!val) return;
    var err = $('#loginErr');
    err.hidden = true;
    api('/api/auth', { method: 'POST', body: { pin: val } }).then(function () {
      pin = val;
      localStorage.setItem(PIN_KEY, pin);
      boot();
    }).catch(function (e) {
      err.hidden = false;
      err.textContent = e.status === 401
        ? 'PIN incorreto. Tente de novo ou use “Esqueci o PIN”.'
        : 'Não consegui falar com o servidor (HTTP ' + (e.status || 'sem conexão') +
          '). Abra o painel em http://' + location.hostname + ':8001/painel';
      $('#pinInput').select();
    });
  });

  function showForgot(on) {
    $('#loginForm').hidden = on;
    $('#forgotForm').hidden = !on;
    $('#forgotErr').hidden = true;
    $('#forgotOk').hidden = true;
    setTimeout(function () { (on ? $('#forgotEmail') : $('#pinInput')).focus(); }, 50);
  }

  $('#forgotOpen').addEventListener('click', function () { showForgot(true); });
  $('#forgotBack').addEventListener('click', function () { showForgot(false); });

  $('#forgotForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('#forgotErr');
    var ok = $('#forgotOk');
    err.hidden = true;
    ok.hidden = true;
    fetch('/api/pin/forgot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: $('#forgotEmail').value.trim() }),
      cache: 'no-store'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var e2 = new Error(d.error || ('erro ' + r.status));
          e2.status = r.status;
          throw e2;
        }
        return d;
      });
    }).then(function () {
      ok.hidden = false;
    }).catch(function (e2) {
      err.hidden = false;
      err.textContent = e2.message || 'Não consegui enviar o e-mail agora';
    });
  });

  $('#changePin').addEventListener('click', function () {
    var hint = $('#pinHint');
    var cur = $('#pinCur').value;
    var nw = $('#pinNew').value.trim();
    hint.hidden = true;
    if (!cur || !nw) {
      hint.hidden = false;
      hint.textContent = 'Preencha o PIN atual e o novo PIN.';
      return;
    }
    var btn = $('#changePin');
    btn.disabled = true;
    api('/api/admin/pin', { method: 'POST', body: { current: cur, new: nw } })
      .then(function () {
        pin = nw;
        localStorage.setItem(PIN_KEY, pin);
        $('#pinCur').value = '';
        $('#pinNew').value = '';
        hint.hidden = false;
        hint.textContent = 'PIN trocado. Use o novo PIN no próximo login.';
        toast('PIN atualizado');
      }).catch(function (e) {
        hint.hidden = false;
        hint.textContent = e.message || 'Não consegui trocar o PIN';
      }).then(function () { btn.disabled = false; });
  });

  window.addEventListener('error', function () {
    var err = $('#loginErr');
    if (err && !$('#login').hidden) {
      err.hidden = false;
      err.textContent = 'Falha ao carregar o painel. Recarregue a página.';
    }
  });

  function logout(silent) {
    localStorage.removeItem(PIN_KEY);
    pin = '';
    clearTimeout(pollTimer);
    $('#app').hidden = true;
    $('#app').classList.remove('menu-open');
    document.body.classList.remove('menu-lock');
    $('#login').hidden = false;
    if (!silent) toast('Saiu do painel');
    setTimeout(function () { $('#pinInput').focus(); }, 50);
  }

  $('#logoutBtn').addEventListener('click', function () { logout(false); });

  // ---------------------------------------------------------------- boot

  function boot() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    loadAll().then(function () {
      /* ?aba= manda (links de push); senão volta para a aba em que estava
         nesta mesma sessão. Visita nova sempre abre no Início. */
      var wanted = null;
      try { wanted = new URLSearchParams(location.search).get('aba'); } catch (e) {}
      var saved = null;
      try { saved = sessionStorage.getItem(TAB_KEY); } catch (e) {}
      if (wanted && $('#tab-' + wanted)) setTab(wanted, true);
      else if (saved && saved !== activeTab && $('#tab-' + saved)) setTab(saved, true);
      if (window.innerWidth > 760) $('#pinInput').blur();
    });
    initPanelPush();
    clearTimeout(pollTimer);
    pollTimer = setTimeout(pollOrders, 15000);
  }

  function loadAll() {
    return api('/api/admin/all').then(function (d) {
      state.store = d.store || {};
      state.products = d.products || [];
      state.orders = d.orders || [];
      state.mp = d.mp || {};
      state.couriers = d.couriers || [];
      state.courierOn = !!(d.courier_cfg && d.courier_cfg.on);
      state.appDevices = d.appDevices || 0;
      state.broadcastLog = d.broadcast_log || [];
      cashLog = d.cash || [];
      alertNewOrders(syncOrders(state.orders));
      renderAll();
    }).catch(function (e) {
      if (e.status === 401) {
        logout(true); /* PIN salvo não vale mais — volta pro login sem alarme */
      } else {
        toast('Erro ao carregar: ' + e.message);
      }
    });
  }

  function pollOrders() {
    if (!pin) return; /* deslogado: o ciclo para (não fica tentando PIN velho) */
    api('/api/admin/orders').then(function (d) {
      state.orders = d.orders || [];
      alertNewOrders(syncOrders(state.orders));
      renderOrders();
      renderDashboard();
    }).catch(function (e) {
      /* PIN trocado em outro aparelho: volta pro login e para de insistir */
      if (e && e.status === 401) logout(true);
    }).then(function () {
      if (!pin) return;
      /* Pix em aberto: confere de 4 em 4 s para o "Pix pago" aparecer na hora */
      var pendingPix = (state.orders || []).some(function (o) {
        return o.pix && !o.paid && Number(o.status) < 4;
      });
      clearTimeout(pollTimer);
      pollTimer = setTimeout(pollOrders, pendingPix ? 4000 : 15000);
    });
  }

  // ---------------------------------------------------------------- render

  function renderAll() {
    renderBrand();
    renderProducts();
    renderPdv();
    renderStock();
    renderOrders();
    renderDashboard();
    renderStore();
    renderMp();
    renderCouriers();
    renderCash();
    renderBroadcast();
  }

  function renderBrand() {
    var s = state.store;
    var logo = imgSrc(s.logo) || '/icons/icon-192.png';
    $('#brandName').textContent = s.name || 'Minha loja';
    $('#brandLogo').src = logo;
    $('#loginLogo').src = logo;
    var open = s.openNow !== undefined ? s.openNow === true : s.open !== false;
    var btn = $('#openToggle');
    btn.className = 'pill ' + (open ? 'green' : 'red');
    btn.innerHTML = '<i class="led"></i>' + (open ? 'Aberto' : 'Fechado');
    btn.title = s.hoursAuto ? 'Horário automático — mude na aba Loja' : 'Abrir / fechar a loja';
    $('#brandStatus').textContent = (open ? 'loja aberta' : 'loja fechada') +
      (s.hoursAuto ? ' · automático' : '');
    document.title = (s.name || 'Loja') + ' — Painel';
  }

  function stockBadge(p) {
    if (p.active === false) return '<span class="badge off">Oculto</span>';
    if (p.stock === 0) return '<span class="badge out">Esgotado</span>';
    if (p.stock != null && p.stock <= 5) return '<span class="badge low">Restam ' + p.stock + '</span>';
    return '';
  }

  function renderProducts() {
    var total = state.products.length;
    var live = state.products.filter(function (p) { return p.active !== false; }).length;
    $('#prodCount').textContent = total + ' itens · ' + live + ' aparecendo no cardápio';

    if (!total) {
      $('#productGrid').innerHTML =
        '<div class="empty-state"><div class="ico">🍔</div><b>Nenhum produto ainda</b>' +
        '<small>Toque em “Novo produto” para começar.</small></div>';
      return;
    }

    $('#productGrid').innerHTML = state.products.map(function (p) {
      var img = p.img
        ? '<img src="' + esc(imgSrc(p.img)) + '" alt="" loading="lazy">'
        : '<div class="ph">🍔</div>';
      var stockTxt = p.stock == null ? 'estoque ilimitado' : p.stock + ' em estoque';
      return '<article class="pcard" data-id="' + esc(p.id) + '">' +
        '<div class="pcard-img">' + img + stockBadge(p) + '</div>' +
        '<div class="pcard-body">' +
        '<h3>' + esc(p.name) + '</h3>' +
        '<span class="price">' + money(p.price) + '</span>' +
        '<div class="meta"><span>' + esc(catMap()[p.cat] || p.cat || '—') + '</span><span>' + esc(stockTxt) + '</span></div>' +
        '<div class="pcard-foot"><button class="btn ghost small" type="button" data-edit="' + esc(p.id) + '">Editar</button></div>' +
        '</div></article>';
    }).join('');
  }

  function renderStock() {
    $('#stockList').innerHTML = state.products.map(function (p) {
      var inf = p.stock == null;
      var small = inf ? 'ilimitado' : (p.stock === 0 ? 'esgotado' : p.stock + ' unidades');
      return '<div class="srow" data-id="' + esc(p.id) + '">' +
        (p.img ? '<img src="' + esc(imgSrc(p.img)) + '" alt="">' : '') +
        '<div class="sinfo"><b>' + esc(p.name) + '</b>' +
        '<small class="' + (p.stock === 0 ? 'out' : '') + '">' + esc(small) + '</small></div>' +
        '<div class="stepper">' +
        '<button type="button" data-step="-1" aria-label="Diminuir">−</button>' +
        '<input type="number" min="0" step="1" inputmode="numeric" value="' + (inf ? '' : p.stock) + '" placeholder="∞">' +
        '<button type="button" data-step="1" aria-label="Aumentar">+</button>' +
        '</div>' +
        '<label class="inf-toggle"><input type="checkbox" data-inf ' + (inf ? 'checked' : '') + '> ilimitado</label>' +
        '</div>';
    }).join('');
  }

  function updateStockLabels() {
    state.products.forEach(function (p) {
      var row = $('.srow[data-id="' + p.id + '"]');
      if (!row) return;
      var small = $('.sinfo small', row);
      var inf = p.stock == null;
      small.textContent = inf ? 'ilimitado' : (p.stock === 0 ? 'esgotado' : p.stock + ' unidades');
      small.classList.toggle('out', p.stock === 0);
    });
  }

  function orderMatches(o) {
    if (ordFilter === 'sched') {
      if (!o.scheduled) return false;
    } else if (ordFilter !== 'all' &&
               String(Math.min(4, Math.max(1, Number(o.status) || 1))) !== ordFilter) return false;
    if (!ordQuery) return true;
    var hay = (String(o.num || '') + ' ' + String(o.name || '') + ' ' +
      String(o.phone || '') + ' ' + String(o.addr || '')).toLowerCase();
    return hay.indexOf(ordQuery) >= 0;
  }

  /* link de WhatsApp para avisar o cliente sobre o pedido */
  function waLink(o) {
    var tel = String(o.phone || '').replace(/\D/g, '');
    if (tel.length < 10) return '';
    var full = (tel.indexOf('55') === 0 && tel.length >= 12) ? tel : '55' + tel;
    var first = (o.name || '').split(' ')[0];
    var msg = 'Olá' + (first ? ' ' + first : '') + '! Seu pedido #' + o.num +
      (o.mode === 'pickup' ? ' está pronto para retirada 🏪' : ' saiu para entrega 🛵 Já está a caminho.');
    return 'https://wa.me/' + full + '?text=' + encodeURIComponent(msg);
  }

  function renderOrders() {
    var pixList = state.orders.filter(pixPending);
    var queue = state.orders.filter(function (o) { return !pixPending(o); });

    /* badge só conta o que precisa ser feito (Pix pago ou outro pagamento) */
    var toDo = queue.filter(function (o) { return Number(o.status) < 4; }).length;
    var badge = $('#ordersBadge');
    badge.hidden = toDo === 0;
    badge.textContent = toDo;

    var box = $('#ordersList');
    if (!state.orders.length) {
      box.innerHTML = '<div class="empty-state"><div class="ico">🧾</div><b>Nenhum pedido ainda</b>' +
        '<small>Os pedidos feitos no app aparecem aqui.</small></div>';
      renderPixPending([]);
      return;
    }
    if (!queue.length) {
      box.innerHTML = '<div class="empty-state"><div class="ico">🍰</div><b>Nada para fazer agora</b>' +
        '<small>Os pedidos pagos aparecem aqui assim que o Pix cair.</small></div>';
      renderPixPending(pixList);
      return;
    }

    var shown = queue.filter(orderMatches);
    if (!shown.length) {
      box.innerHTML = '<div class="empty-state"><div class="ico">🔎</div><b>Nenhum pedido com esses filtros</b>' +
        '<small>Troque a etapa, a busca ou volte para “Todos”.</small></div>';
      renderPixPending(pixList);
      return;
    }

    box.innerHTML = shown.map(function (o) {
      var st = Math.min(4, Math.max(1, Number(o.status) || 1));
      var isPdv = o.channel === 'pdv';
      var when = o.createdAt
        ? new Date(o.createdAt * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
        : (o.time || '—');
      var items = (o.items || []).map(function (it) {
        return '<li><span>' + it.qty + '× ' + esc(it.name) + '</span><b>' + money(it.unit * it.qty) + '</b></li>';
      }).join('');
      var tel = String(o.phone || '').replace(/\D/g, '');
      var waHref = waLink(o);
      var mbHref = o.mtoken
        ? location.origin + '/motoboy/?o=' + encodeURIComponent(o.num) + '&t=' + encodeURIComponent(o.mtoken)
        : '';
      var labels = o.mode === 'pickup' ? STATUS_PICKUP : STATUS;
      var disc = Number(o.discount) || 0;
      var who = String(o.name || '').trim();

      /* Motoboys parceiros: escolher + chamar (o link por pedido continua
         aparecendo logo acima, para quem preferir o jeito antigo). */
      var courierBox = '';
      if (state.courierOn && !isPdv && o.mode !== 'pickup' && st < 4) {
        var assigned = o.courier && o.courier.id;
        var actives = (state.couriers || []).filter(function (c) { return c.active !== false; });
        var courierTag = assigned
          ? '<span class="courier-tag">🛵 ' + esc(o.courier.name) +
            (Number(o.courierCalls) > 1 ? ' · ' + o.courierCalls + '×' : '') + '</span>'
          : '';
        var waFallback = assigned ? courierWaHref(o.courier, o.num) : '';
        var pick = '';
        if (actives.length) {
          var curId = assigned || (actives.length === 1 ? actives[0].id : '');
          var cOpts = (assigned ? '' : '<option value="">Escolher…</option>') +
            actives.map(function (c) {
              return '<option value="' + esc(c.id) + '"' + (c.id === curId ? ' selected' : '') + '>' +
                esc(c.name) + '</option>';
            }).join('');
          pick = '<select class="courier-pick" data-cpick="' + esc(o.num) + '" aria-label="Entregador">' + cOpts + '</select>' +
            '<button type="button" class="mb-call" data-call="' + esc(o.num) + '">🛵 ' +
            (assigned ? 'Chamar de novo' : 'Chamar motoboy') + '</button>';
        }
        if (pick || courierTag || waFallback) {
          courierBox = '<div class="mb-line courier-line">' + pick + courierTag +
            (waFallback ? '<a class="courier-wa" href="' + esc(waFallback) + '" target="_blank" rel="noopener">📱 Cobrar no WhatsApp</a>' : '') +
            '</div>';
        }
      }
      return '<article class="order' + (st === 1 && !isPdv ? ' new' : '') + '" data-num="' + esc(o.num) + '">' +
        '<div class="order-head">' +
        '<div><b>#' + esc(o.num) + '</b>' +
          (who ? ' <span class="who">' + esc(who) + '</span>' : '') +
          ' <span class="when">' + when + '</span>' +
          (isPdv ? ' <span class="pdv-tag">Balcão</span>' : '') +
          (o.scheduled ? ' <span class="sched-tag">📅 ' + esc(fmtSched(o.scheduled)) + '</span>' : '') +
          (o.mode === 'pickup' ? ' <span class="pickup-tag">🏪 Retirada</span>' : '') + '</div>' +
        '<div class="order-head-right">' +
        '<span class="status-pill st' + st + '">' + esc(labels[st - 1]) + '</span>' +
        '<span class="order-total">' + money(o.total) + '</span>' +
        '</div>' +
        '</div>' +
        '<ul class="order-items">' + items + '</ul>' +
        (disc > 0 ? '<div class="order-disc">Desconto −' + money(disc) + '</div>' : '') +
        '<div class="order-meta">' +
        (isPdv ? '<span>🏪 Venda no balcão</span>'
               : (o.mode === 'pickup' ? '' : '<span>📍 ' + esc(o.addr || '—') + '</span>')) +
        (tel ? '<a href="tel:+' + tel + '">📞 ' + esc(tel) + '</a>' : '') +
        '<span>💳 ' + esc(PAY[o.pay] || o.pay || '—') + '</span>' +
        (o.pay === 'cash' && Number(o.cashReceived) > 0
          ? '<span>💵 Troco p/ ' + money(o.cashReceived) + '</span>' : '') +
        (o.paid ? '<span class="paid-tag">pago ✅</span>'
                : (o.pix ? '<span class="pix-tag">Pix pendente</span>' : '')) +
        '</div>' +
        '<div class="order-acts">' +
        (!isPdv && st < 4
          ? '<button type="button" class="order-next" data-status="' + (st + 1) + '">→ ' + esc(labels[st]) + '</button>'
          : (isPdv && st === 4 ? '<span class="pdv-done">✓ Venda concluída</span>'
             : (!isPdv ? '<span class="order-done">✓ ' + esc(labels[3]) + '</span>' : ''))) +
        (waHref ? '<a class="order-ic" href="' + waHref + '" target="_blank" rel="noopener" title="Avisar no WhatsApp" aria-label="Avisar no WhatsApp">💬</a>' : '') +
        (mbHref ? '<a class="order-ic" href="' + esc(mbHref) + '" target="_blank" rel="noopener" title="Link do motoboy" aria-label="Link do motoboy">🛵</a>' : '') +
        (isPdv && !o.paid
          ? '<button type="button" class="order-pix-qr" data-pdvpix="' + esc(o.num) + '">Mostrar QR do Pix</button>'
          : '') +
        '<button type="button" class="order-more" data-omenu aria-expanded="false" aria-label="Mais ações" title="Mais ações">⋯</button>' +
        '</div>' +
        '<div class="order-menu" hidden>' +
        (!isPdv && !o.paid && st < 4 && o.pay !== 'pix'
          ? '<button type="button" class="order-paid" data-opaid="' + esc(o.num) + '">💵 Cliente pagou</button>'
          : '') +
        (mbHref ? '<button type="button" class="mb-copy" data-copy="' + esc(mbHref) + '">🔗 Copiar link do motoboy</button>' : '') +
        '<button type="button" class="order-rcp" data-rcp="' + esc(o.num) + '">🧾 Recibo</button>' +
        (st > 1 && !isPdv
          ? '<button type="button" class="order-back" data-status="' + (st - 1) + '">↩ Voltar para ' + esc(labels[st - 2]) + '</button>'
          : '') +
        ((isPdv || st < 4)
          ? '<button type="button" class="order-cancel" data-ocancel="' + esc(o.num) + '">✕ Cancelar pedido</button>'
          : '') +
        '<button type="button" class="order-del" data-odel aria-label="Apagar pedido">🗑 Apagar pedido</button>' +
        courierBox +
        '</div>' +
        '</article>';
    }).join('');
    renderPixPending(pixList);
  }

  /* seção "Aguardando Pix": cards esmaecidos, sem botões de produção;
     o servidor expira sozinho depois de 30 min sem pagamento */
  function renderPixPending(list) {
    var wrap = $('#pixPendingWrap');
    var box = $('#pixPendingList');
    if (!wrap || !box) return;
    wrap.hidden = !list.length;
    if (!list.length) { box.innerHTML = ''; return; }
    $('#pixPendingTitle').textContent = 'Aguardando Pix (' + list.length + ')';
    box.innerHTML = list.map(function (o) {
      var when = o.createdAt
        ? new Date(o.createdAt * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
        : (o.time || '—');
      var items = (o.items || []).map(function (it) {
        return '<li><span>' + it.qty + '× ' + esc(it.name) + '</span><b>' + money(it.unit * it.qty) + '</b></li>';
      }).join('');
      var tel = String(o.phone || '').replace(/\D/g, '');
      var who = String(o.name || '').trim();
      return '<article class="order pending" data-num="' + esc(o.num) + '">' +
        '<div class="order-head">' +
        '<div><b>#' + esc(o.num) + '</b>' +
          (who ? ' <span class="who">' + esc(who) + '</span>' : '') +
          ' <span class="when">' + when + '</span></div>' +
        '<span class="order-total">' + money(o.total) + '</span>' +
        '</div>' +
        '<ul class="order-items">' + items + '</ul>' +
        '<div class="order-meta">' +
        '<span>📍 ' + esc(o.addr || '—') + '</span>' +
        (tel ? '<span>📞 ' + esc(tel) + '</span>' : '') +
        '<span class="pix-tag">Pix pendente</span>' +
        '<span class="pix-left" data-expire="' + (o.pixExpiresAt || '') + '"></span>' +
        '</div>' +
        '<div class="status-btns">' +
        '<button type="button" class="order-del" data-pixcancel="' + esc(o.num) + '">✕ Cancelar pedido</button>' +
        '</div>' +
        '</article>';
    }).join('');
    tickExpire();
  }

  function tickExpire() {
    var now = Math.floor(Date.now() / 1000);
    $$('#pixPendingList [data-expire]').forEach(function (el) {
      var at = parseInt(el.getAttribute('data-expire'), 10) || 0;
      if (!at) { el.textContent = ''; return; }
      var left = at - now;
      if (left <= 0) { el.textContent = '⏳ expirando…'; return; }
      var m = Math.floor(left / 60);
      var s = left % 60;
      el.textContent = '⏳ some em ' + m + ':' + (s < 10 ? '0' + s : s);
    });
  }
  setInterval(tickExpire, 1000);

  // ---------------------------------------------------------------- recibo

  var rcpOrder = null;

  function receiptInner(o) {
    var s = state.store || {};
    var ts = Number(o.createdAt) || Math.floor(Date.now() / 1000);
    var d = new Date(ts * 1000);
    var when = pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    var items = (o.items || []).map(function (it) {
      var qty = Number(it.qty) || 1;
      var unit = Number(it.unit) || 0;
      var opts = [];
      if (it.size) opts.push(it.size);
      if (it.extras && it.extras.length) opts = opts.concat(it.extras);
      return '<div class="r-item">' +
        '<div class="r-line"><span>' + qty + 'x ' + esc(it.name) + '</span>' +
        '<span>' + money(unit * qty) + '</span></div>' +
        (opts.length ? '<div class="r-op">' + esc(opts.join(' · ')) + '</div>' : '') +
        '</div>';
    }).join('');
    var lines = '<div class="r-line"><span>Subtotal</span><span>' + money(o.subtotal) + '</span></div>';
    if (Number(o.discount) > 0) {
      lines += '<div class="r-line"><span>Desconto' + (o.coupon ? ' (' + esc(o.coupon) + ')' : '') +
        '</span><span>-' + money(o.discount) + '</span></div>';
    }
    if (Number(o.fee) > 0) {
      lines += '<div class="r-line"><span>Entrega</span><span>' + money(o.fee) + '</span></div>';
    }
    lines += '<div class="r-line r-total"><span>Total</span><span>' + money(o.total) + '</span></div>';
    lines += '<div class="r-line"><span>Pagamento</span><span>' + esc(PAY[o.pay] || o.pay || '-') + '</span></div>';
    if (Number(o.cashReceived) > 0) {
      lines += '<div class="r-line"><span>Recebido</span><span>' + money(o.cashReceived) + '</span></div>' +
        '<div class="r-line"><span>Troco</span><span>' + money(o.change) + '</span></div>';
    }
    return '<div class="r-head"><b>' + esc(s.name || 'Minha loja') + '</b>' +
      (s.address ? '<div>' + esc(s.address) + '</div>' : '') +
      (s.whatsapp ? '<div>WhatsApp: ' + esc(s.whatsapp) + '</div>' : '') +
      '</div>' +
      '<div class="r-meta">Pedido #' + esc(o.num) + ' · ' + when + '</div>' +
      (o.name ? '<div class="r-meta">' + esc(o.name) + '</div>' : '') +
      '<div class="r-sep"></div>' + items +
      '<div class="r-sep"></div>' + lines +
      (o.note ? '<div class="r-sep"></div><div class="r-op">Obs: ' + esc(o.note) + '</div>' : '') +
      '<div class="r-foot">Obrigado pela preferência!</div>';
  }

  var RCP_CSS = 'body{margin:0;padding:0;font:12px/1.45 "Courier New",monospace;color:#000;background:#fff}' +
    '.receipt{width:58mm;margin:0 auto;padding:4mm 3mm}' +
    '.r-head{text-align:center;margin-bottom:6px}.r-head b{font-size:14px}' +
    '.r-meta{text-align:center;font-size:11px}' +
    '.r-sep{border-top:1px dashed #000;margin:6px 0}' +
    '.r-line{display:flex;justify-content:space-between;gap:8px}' +
    '.r-line span:last-child{white-space:nowrap}' +
    '.r-op{font-size:10.5px;padding-left:10px}' +
    '.r-total{font-size:14px;font-weight:700;border-top:1px solid #000;margin-top:4px;padding-top:4px}' +
    '.r-foot{text-align:center;margin-top:10px;font-size:11px}' +
    '@media print{@page{margin:0}}';

  function openReceipt(o) {
    var box = $('#rcpBody');
    if (!box || !o) return;
    rcpOrder = o;
    box.innerHTML = receiptInner(o);
    $('#rcpModal').hidden = false;
  }

  function printReceipt(o) {
    if (!o) return;
    var f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(f);
    var doc = f.contentWindow.document;
    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"><title>Recibo #' + esc(o.num) +
      '</title><style>' + RCP_CSS + '</style></head><body><div class="receipt">' +
      receiptInner(o) + '</div></body></html>');
    doc.close();
    setTimeout(function () {
      try {
        f.contentWindow.focus();
        f.contentWindow.print();
      } catch (e) {
        toast('Não deu para abrir a impressão');
      }
      setTimeout(function () { if (f.parentNode) f.parentNode.removeChild(f); }, 60000);
    }, 200);
  }

  $('#rcpPrint').addEventListener('click', function () { printReceipt(rcpOrder); });
  ['#rcpClose', '#rcpX'].forEach(function (sel) {
    $(sel).addEventListener('click', function () {
      $('#rcpModal').hidden = true;
      rcpOrder = null;
    });
  });

  function deliveryCfg() {
    var d = state.store.delivery || {};
    return {
      mode: d.mode === 'km' ? 'km' : 'fixed',
      base: d.base != null ? Number(d.base) : 3,
      perKm: d.perKm != null ? Number(d.perKm) : 2,
      minFee: d.minFee != null ? Number(d.minFee) : 6.9,
      maxKm: d.maxKm != null ? Number(d.maxKm) : 0,
      roadFactor: d.roadFactor != null ? Number(d.roadFactor) : 1.3
    };
  }

  function renderMp() {
    var m = state.mp || {};
    var st = $('#mpStatus');
    if (!st) return;
    if (m.configured) {
      st.className = 'mp-status is-on';
      st.textContent = 'Mercado Pago configurado' + (m.account ? ' · ' + m.account : '') +
        (m.on ? ' · Pix automático ativo' : ' · Pix automático desligado');
    } else {
      st.className = 'mp-status';
      st.textContent = 'Mercado Pago não configurado — o Pix do checkout não é cobrado automaticamente';
    }
    $('#mpOn').checked = !!m.on;
    $('#mpToken').value = '';
    $('#mpToken').placeholder = m.configured
      ? 'configurado — deixe em branco para manter'
      : 'APP_USR-...';
    $('#mpClear').hidden = !m.configured;
    $('#mpHint').hidden = true;
  }

  function mpSave() {
    var btn = $('#mpSave');
    var token = $('#mpToken').value.trim();
    btn.disabled = true;
    api('/api/admin/mp', { method: 'POST', body: { token: token, on: $('#mpOn').checked } })
      .then(function (d) {
        state.mp = d.mp || {};
        renderMp();
        toast(d.mp && d.mp.on ? 'Pix automático ativo' : 'Token salvo');
      })
      .catch(function (e) {
        var hint = $('#mpHint');
        hint.hidden = false;
        hint.textContent = e.message;
        toast(e.message);
      })
      .then(function () { btn.disabled = false; });
  }

  $('#mpSave').addEventListener('click', mpSave);

  $('#mpClear').addEventListener('click', function () {
    if (!window.confirm('Remover o token do Mercado Pago? O Pix automático para de funcionar.')) return;
    api('/api/admin/mp', { method: 'POST', body: { clear: true } })
      .then(function (d) {
        state.mp = d.mp || {};
        renderMp();
        toast('Token do Mercado Pago removido');
      })
      .catch(function (e) { toast(e.message); });
  });

  /* ------------------------------------------------------------- motoboys */

  /* Entregadores parceiros: cadastro, link permanente e app Android.
     O toggle liga o botão "Chamar motoboy" nos pedidos; o link por pedido
     (gerado na criação) continua igual. */

  var courierApkVer = false;    // versão do APK consultada uma vez

  function phonePretty(d) {
    d = String(d || '').replace(/\D/g, '');
    if (d.length === 13) return '+' + d.slice(0, 2) + ' (' + d.slice(2, 4) + ') ' + d.slice(4, 9) + '-' + d.slice(9);
    if (d.length === 11) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
    if (d.length === 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
    return d;
  }

  function courierWaHref(c, num) {
    var d = String((c && c.phone) || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.length <= 11) d = '55' + d;
    var first = String((c && c.name) || '').split(' ')[0];
    var msg = num
      ? 'Olá' + (first ? ' ' + first : '') + '! O pedido #' + num + ' está pronto para retirada na loja.'
      : '';
    return 'https://wa.me/' + d + (msg ? '?text=' + encodeURIComponent(msg) : '');
  }

  function renderCouriers() {
    var on = $('#courierOn');
    if (!on) return;
    on.checked = !!state.courierOn;
    var box = $('#courierList');
    var list = state.couriers || [];
    if (!list.length) {
      box.innerHTML = '<div class="fee-hint">Nenhum entregador cadastrado ainda.</div>';
    } else {
      box.innerHTML = list.map(function (c) {
        var link = c.link ? location.origin + c.link : '';
        var wa = courierWaHref(c, '');
        return '<div class="courier-row' + (c.active === false ? ' off' : '') + '" data-cid="' + esc(c.id) + '">' +
          '<div class="courier-who"><b>' + esc(c.name) + '</b>' +
            '<small>' + esc(phonePretty(c.phone)) +
            (c.hasPush ? ' · 🔔 avisos ativos' : ' · sem avisos ainda') + '</small>' +
          '</div>' +
          '<div class="courier-acts">' +
          (link ? '<button type="button" class="mb-copy" data-ccopy="' + esc(link) + '">🔗 Copiar link</button>' : '') +
          (wa ? '<a class="courier-wa" href="' + esc(wa) + '" target="_blank" rel="noopener">📱 WhatsApp</a>' : '') +
          '<button type="button" class="mb-copy" data-crot="' + esc(c.id) + '" title="Gera um link novo e invalida o antigo">🔄 Novo link</button>' +
          '<button type="button" class="mb-copy" data-ctog="' + esc(c.id) + '">' +
            (c.active === false ? '✅ Ativar' : '⏸ Desativar') + '</button>' +
          '<button type="button" class="order-del" data-cdel="' + esc(c.id) + '" aria-label="Excluir entregador">🗑</button>' +
          '</div></div>';
      }).join('');
    }

    if (!courierApkVer) {
      courierApkVer = true;
      fetch('/motoboy/app/version.json', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (v) {
          if (!v) return;
          var tag = $('#courierApkVer');
          if (tag) tag.textContent = 'versão ' + v.version +
            (v.size ? ' · ' + Math.round(v.size / 1024) + ' KB' : '');
          var a = $('#courierApk');
          if (a && v.sha256) a.title = 'sha256 ' + v.sha256;
        })
        .catch(function () { /* APK ainda não publicado */ });
    }
  }

  $('#courierOn').addEventListener('change', function () {
    var btn = $('#courierOn');
    var want = btn.checked;
    btn.disabled = true;
    api('/api/admin/couriers/config', { method: 'POST', body: { on: want } })
      .then(function (d) {
        state.courierOn = !!(d && d.on);
        btn.checked = state.courierOn;
        renderOrders();
        toast(state.courierOn ? 'Motoboys parceiros ligados' : 'Motoboys parceiros desligados');
      })
      .catch(function (e) { btn.checked = !want; toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  $('#courierAdd').addEventListener('click', function () {
    var name = $('#courierName').value.trim();
    var phone = $('#courierPhone').value.replace(/\D/g, '');
    if (name.length < 2) { toast('Informe o nome do entregador'); $('#courierName').focus(); return; }
    if (phone.length < 10 || phone.length > 13) { toast('Telefone inválido — use DDD + número'); $('#courierPhone').focus(); return; }
    var btn = $('#courierAdd');
    btn.disabled = true;
    api('/api/admin/couriers', { method: 'POST', body: { name: name, phone: phone } })
      .then(function (d) {
        state.couriers.push(d.courier);
        $('#courierName').value = '';
        $('#courierPhone').value = '';
        renderCouriers();
        renderOrders();
        toast('Entregador ' + d.courier.name + ' cadastrado — copie o link e mande para ele');
      })
      .catch(function (e) { toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  $('#courierList').addEventListener('click', function (e) {
    var copyB = e.target.closest('[data-ccopy]');
    if (copyB) {
      copyText(copyB.dataset.ccopy)
        .then(function () { toast('Link do entregador copiado'); })
        .catch(function (err) { toast(err.message); });
      return;
    }

    var rotB = e.target.closest('[data-crot]');
    if (rotB) {
      if (!confirm('Gerar um link novo?\n\nO link antigo para de funcionar na hora (o app dele vai pedir o link de novo).')) return;
      rotB.disabled = true;
      api('/api/admin/couriers/' + encodeURIComponent(rotB.dataset.crot), { method: 'PUT', body: { rotate: true } })
        .then(function (d) {
          state.couriers = state.couriers.map(function (c) { return c.id === d.courier.id ? d.courier : c; });
          renderCouriers();
          toast('Link novo gerado — mande para o entregador');
        })
        .catch(function (err) { toast(err.message); })
        .then(function () { rotB.disabled = false; });
      return;
    }

    var togB = e.target.closest('[data-ctog]');
    if (togB) {
      var cur = state.couriers.filter(function (c) { return c.id === togB.dataset.ctog; })[0];
      if (!cur) return;
      togB.disabled = true;
      api('/api/admin/couriers/' + encodeURIComponent(cur.id), { method: 'PUT', body: { active: !(cur.active !== false) } })
        .then(function (d) {
          state.couriers = state.couriers.map(function (c) { return c.id === d.courier.id ? d.courier : c; });
          renderCouriers();
          renderOrders();
          toast(d.courier.active !== false ? cur.name + ' ativado' : cur.name + ' desativado — não recebe novas chamadas');
        })
        .catch(function (err) { toast(err.message); })
        .then(function () { togB.disabled = false; });
      return;
    }

    var delB = e.target.closest('[data-cdel]');
    if (delB) {
      var dc = state.couriers.filter(function (c) { return c.id === delB.dataset.cdel; })[0];
      if (!dc || !confirm('Excluir o entregador ' + dc.name + '?')) return;
      delB.disabled = true;
      var rm = function (force) {
        return api('/api/admin/couriers/' + encodeURIComponent(dc.id) + (force ? '?force=1' : ''), { method: 'DELETE' }).then(function () {
          state.couriers = state.couriers.filter(function (c) { return c.id !== dc.id; });
          renderCouriers();
          renderOrders();
          toast(dc.name + ' removido');
        }).catch(function (err) {
          if (err.status === 409 && err.body && (err.body.activeOrders || []).length) {
            var nums = err.body.activeOrders.join(', #');
            if (confirm('Esse entregador ainda tem pedido(s) em andamento: #' + nums +
                        '.\n\nRemover mesmo assim? O link de cada pedido continua funcionando.')) {
              return rm(true);
            }
            delB.disabled = false;
            return;
          }
          delB.disabled = false;
          toast(err.message);
        });
      };
      rm(false);
      return;
    }
  });

  function renderStore() {
    var s = state.store;
    var d = deliveryCfg();
    $('#storeLogo').src = imgSrc(s.logo) || '/icons/icon-192.png';
    $('#stName').value = s.name || '';
    $('#stTagline').value = s.tagline || '';
    $('#stFee').value = s.fee != null ? s.fee : '';
    $('#stMin').value = s.minOrder != null ? s.minOrder : '';
    $('#stWa').value = s.whatsapp || '';
    $('#stHours').value = s.hours || '';
    $('#stAddr').value = s.address || '';
    $('#stCity').value = s.city || '';
    $('#stUf').value = s.uf || '';
    $('#stEmail').value = s.email || '';
    $('#stOriginCep').value = s.originCep || '';
    stOriginCepLoaded = String(s.originCep || '').replace(/\D/g, '');
    stOriginLat = (s.originLat != null && isFinite(Number(s.originLat))) ? Number(s.originLat) : null;
    stOriginLon = (s.originLon != null && isFinite(Number(s.originLon))) ? Number(s.originLon) : null;
    syncOriginMap();
    $('#stMode').value = d.mode;
    $('#stBase').value = d.base;
    $('#stPerKm').value = d.perKm;
    $('#stMinFee').value = d.minFee;
    $('#stMaxKm').value = d.maxKm;
    $('#stRoad').value = d.roadFactor;
    var sc = schedCfg();
    $('#stSchedOn').checked = sc.on;
    $('#stSchedPickup').checked = sc.pickup;
    $('#stSchedLead').value = sc.leadMin;
    $('#stSchedCap').value = sc.slotCap;
    renderFeePreview();
    renderHours();
    renderBanners(s.banners);
    renderPopup(s.popup);
    renderPopularPick();
    renderSuggestPick();
    renderSizes();
    renderExtras();
    renderCategoriesSection();
    renderCoupons();
  }

  /* ---------------- ponto da loja no mapa ---------------- */

  function setOriginPoint(lat, lon, byUser) {
    stOriginLat = Math.round(Number(lat) * 1e6) / 1e6;
    stOriginLon = Math.round(Number(lon) * 1e6) / 1e6;
    if (stOriginMap) {
      if (!stOriginMarker) {
        stOriginMarker = L.marker([stOriginLat, stOriginLon], { draggable: true }).addTo(stOriginMap);
        stOriginMarker.on('dragend', function () {
          var p = stOriginMarker.getLatLng();
          setOriginPoint(p.lat, p.lng, true);
        });
      } else {
        stOriginMarker.setLatLng([stOriginLat, stOriginLon]);
      }
    }
    if (byUser) {
      var hint = $('#stOriginMapHint');
      if (hint) hint.textContent = 'Ponto marcado — arraste o pino para ajustar e salve a Loja.';
      lojaDirty = true;
    }
  }

  function syncOriginMap() {
    var box = $('#stOriginMap');
    if (!box || typeof L === 'undefined') return;
    if (!stOriginMap) {
      stOriginMap = L.map(box, { zoomControl: true }).setView([-8.05, -34.9], 13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '© OpenStreetMap'
      }).addTo(stOriginMap);
      stOriginMap.on('click', function (ev) {
        setOriginPoint(ev.latlng.lat, ev.latlng.lng, true);
      });
    }
    setTimeout(function () { stOriginMap.invalidateSize(); }, 80);
    if (stOriginLat != null && stOriginLon != null) {
      setOriginPoint(stOriginLat, stOriginLon, false);
      stOriginMap.setView([stOriginLat, stOriginLon], Math.max(stOriginMap.getZoom(), 16));
      var hint = $('#stOriginMapHint');
      if (hint) hint.textContent = 'Ponto da loja salvo. Toque no mapa para ajustar.';
    }
  }

  $('#stOriginCep').addEventListener('input', function () {
    var v = this.value.replace(/\D/g, '');
    if (v !== stOriginCepLoaded) {
      /* CEP novo = outro lugar: descarta o ponto antigo até marcar de novo */
      stOriginLat = stOriginLon = null;
      if (stOriginMap && stOriginMarker) {
        stOriginMap.removeLayer(stOriginMarker);
        stOriginMarker = null;
      }
      var hint = $('#stOriginMapHint');
      if (hint) hint.textContent = 'Toque no mapa para marcar o ponto exato de onde o motoboy sai.';
    }
  });

  /* ---------------- horário de funcionamento ---------------- */

  var DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

  function schedCfg() {
    var d = state.store.sched;
    var out = { on: true, leadMin: 120, slotCap: 2, pickup: true };
    if (d && typeof d === 'object') {
      if (d.on !== undefined) out.on = d.on !== false;
      if (d.pickup !== undefined) out.pickup = d.pickup !== false;
      if (isFinite(Number(d.leadMin))) out.leadMin = Math.max(0, Math.round(Number(d.leadMin)));
      if (isFinite(Number(d.slotCap))) out.slotCap = Math.max(0, Math.round(Number(d.slotCap)));
    }
    return out;
  }

  function scheduleCfg() {
    var s = state.store.schedule;
    var out = [];
    for (var i = 0; i < 7; i++) {
      var d = Array.isArray(s) && s[i] ? s[i] : {};
      out.push({
        closed: d.closed === true,
        from: /^\d{1,2}:\d{2}$/.test(d.from || '') ? d.from : '18:00',
        to: /^\d{1,2}:\d{2}$/.test(d.to || '') ? d.to : '23:30'
      });
    }
    return out;
  }

  function hmMin(v) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(v || '');
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
  }

  function openNow(sched, now) {
    now = now || new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var today = now.getDay();
    var yesterday = (today + 6) % 7;
    var d = sched[today];
    if (!d.closed) {
      var f = hmMin(d.from), t = hmMin(d.to);
      if (f < t && f <= nowMin && nowMin < t) return true;
      if (f > t && nowMin >= f) return true;
    }
    var y = sched[yesterday];
    if (!y.closed) {
      var f2 = hmMin(y.from), t2 = hmMin(y.to);
      if (f2 > t2 && nowMin < t2) return true;
    }
    return false;
  }

  function renderHours() {
    $('#stHoursAuto').checked = state.store.hoursAuto === true;
    $('#hoursGrid').innerHTML = scheduleCfg().map(function (d, i) {
      return '<div class="hs-row' + (d.closed ? ' is-off' : '') + '" data-day="' + i + '">' +
        '<span class="hs-day">' + DAY_NAMES[i] + '</span>' +
        '<label class="hs-chk" title="Fechado nesse dia"><input type="checkbox" class="hs-closed"' + (d.closed ? ' checked' : '') + '></label>' +
        '<input type="time" class="hs-from" value="' + d.from + '" aria-label="Abre ' + DAY_NAMES[i] + '">' +
        '<input type="time" class="hs-to" value="' + d.to + '" aria-label="Fecha ' + DAY_NAMES[i] + '">' +
        '</div>';
    }).join('');
    updateHoursPreview();
  }

  function readSchedule() {
    return $$('#hoursGrid .hs-row').map(function (row) {
      return {
        closed: $('.hs-closed', row).checked,
        from: $('.hs-from', row).value || '18:00',
        to: $('.hs-to', row).value || '23:30'
      };
    });
  }

  function updateHoursPreview() {
    var el = $('#hoursPreview');
    if (!$('#stHoursAuto').checked) {
      el.innerHTML = 'Automático desligado — vale o botão <b>Aberto/Fechado</b> no topo.';
      return;
    }
    var open = openNow(readSchedule());
    el.innerHTML = 'Agora: <b>' + (open ? 'aberto' : 'fechado') + '</b> segundo esse horário. ' +
      'O app e o aceite de pedidos seguem sozinhos.';
  }

  $('#stHoursAuto').addEventListener('change', updateHoursPreview);

  $('#hoursGrid').addEventListener('input', function (e) {
    var row = e.target.closest('.hs-row');
    if (row && e.target.classList.contains('hs-closed')) {
      row.classList.toggle('is-off', e.target.checked);
    }
    updateHoursPreview();
  });
  $('#hoursGrid').addEventListener('change', updateHoursPreview);

  function previewFee(km) {
    var d = deliveryCfg();
    var base = parseFloat($('#stBase').value) || 0;
    var perKm = parseFloat($('#stPerKm').value) || 0;
    var minFee = parseFloat($('#stMinFee').value) || 0;
    var fee = Math.max(minFee, base + km * perKm);
    return Math.ceil(fee * 2 - 1e-9) / 2;
  }

  function renderFeePreview() {
    var el = $('#feePreview');
    var d = deliveryCfg();
    if (d.mode !== 'km') {
      el.innerHTML = 'Modo taxa fixa: o app cobra o valor <b>Taxa fixa / reserva</b> acima.';
      return;
    }
    var parts = [1, 3, 5, 10].map(function (km) {
      return km + ' km → <b>' + money(previewFee(km)) + '</b>';
    });
    el.innerHTML = parts.join(' · ') + '<br>Arredonda para cima em R$ 0,50 · distância aproximada pelo CEP.';
  }

  ['#stBase', '#stPerKm', '#stMinFee', '#stMaxKm', '#stRoad', '#stMode'].forEach(function (sel) {
    $(sel).addEventListener('input', renderFeePreview);
    $(sel).addEventListener('change', renderFeePreview);
  });

  $('#testCepBtn').addEventListener('click', function () {
    var cep = $('#testCep').value.replace(/\D/g, '');
    var out = $('#testCepResult');
    if (cep.length !== 8) {
      out.className = 'fee-hint err';
      out.textContent = 'Digite os 8 números do CEP de destino.';
      return;
    }
    var btn = this;
    btn.disabled = true;
    out.className = 'fee-hint';
    out.textContent = 'Consultando…';
    var q = '/api/admin/geo/test?cep=' + encodeURIComponent(cep);
    var origin = $('#stOriginCep').value.replace(/\D/g, '');
    if (origin.length === 8) q += '&origin=' + encodeURIComponent(origin);
    api(q).then(function (r) {
      var a = r.addr || {};
      var loc = [a.street, a.district, a.city, a.state].filter(Boolean).join(', ');
      if (r.source === 'km') {
        out.className = 'fee-hint';
        out.innerHTML = loc + '<br>' + String(r.km).replace('.', ',') + ' km → <b>' + money(r.fee) + '</b>';
      } else {
        out.className = 'fee-hint err';
        out.innerHTML = (loc ? loc + '<br>' : '') +
          'Sem frete por km (' + esc(r.reason || 'falhou') + '). O app usaria a taxa fixa de ' + money(state.store.fee || 0) + '.';
      }
    }).catch(function (e) {
      out.className = 'fee-hint err';
      out.textContent = e.message;
    }).then(function () { btn.disabled = false; });
  });

  // ---------------------------------------------------------------- banners

  var DEFAULT_BANNERS = [{ tag: 'Primeira compra', title: 'EXTRA', off: '30% OFF',
    sub: 'no seu primeiro pedido', btn: 'Pedir agora', img: 'img/dish-duplo.webp', active: true, price: 0 }];

  function bannersList() {
    var bl = state.store.banners;
    return Array.isArray(bl) ? bl : DEFAULT_BANNERS.map(function (b) {
      return { tag: b.tag, title: b.title, off: b.off, sub: b.sub, btn: b.btn, pname: b.pname || '', img: b.img, active: b.active, goto: b.goto || 'all', price: b.price || 0 };
    });
  }

  function readBanners() {
    return $$('#bannerList .bn-row').map(function (row) {
      var ar = parseFloat(row.getAttribute('data-ar') || '0');
      return {
        tag: $('.bn-tag', row).value.trim(),
        title: $('.bn-title', row).value.trim(),
        off: $('.bn-off', row).value.trim(),
        sub: $('.bn-sub', row).value.trim(),
        btn: $('.bn-btn', row).value.trim(),
        pname: $('.bn-pname', row).value.trim(),
        img: row.getAttribute('data-img') || '',
        active: $('.bn-active', row).checked,
        goto: $('.bn-goto', row).value,
        price: Math.max(0, Math.min(500, parseFloat($('.bn-price', row).value) || 0)),
        ar: ar > 0 ? Math.round(ar * 1000) / 1000 : 0
      };
    });
  }

  function renderBanners(list) {
    var box = $('#bannerList');
    var arr = Array.isArray(list) ? list : bannersList();
    if (!arr.length) {
      box.innerHTML = '<p class="hint bn-empty">Nenhum banner — a home fica sem o slide.</p>';
      return;
    }
    box.innerHTML = arr.map(function (b, i) {
      var im = b.img ? imgSrc(b.img) : '';
      var ar = Number(b.ar) > 0 ? Number(b.ar) : 0;
      return '<div class="bn-row" data-img="' + esc(b.img || '') + '" data-ar="' + (ar || '') + '">' +
        '<div class="bn-top">' +
          '<b>Banner ' + (i + 1) + '</b>' +
          '<label class="check bn-check"><input type="checkbox" class="bn-active"' + (b.active === false ? '' : ' checked') + '> <span>Ativo</span></label>' +
          '<button type="button" class="btn danger ghost small bn-del" aria-label="Remover banner">✕</button>' +
        '</div>' +
        '<div class="bn-img">' +
          (im ? '<img src="' + esc(im) + '" alt="">' : '<span class="bn-noimg">sem imagem</span>') +
          '<label class="btn ghost small">Trocar imagem<input type="file" class="bn-file" accept="image/*" hidden></label>' +
        '</div>' +
        '<div class="two">' +
          '<label class="field"><span>Selo pequeno</span><input class="bn-tag" type="text" maxlength="24" value="' + esc(b.tag || '') + '"></label>' +
          '<label class="field"><span>Destaque (dourado)</span><input class="bn-off" type="text" maxlength="20" value="' + esc(b.off || '') + '"></label>' +
        '</div>' +
        '<label class="field"><span>Título</span><input class="bn-title" type="text" maxlength="40" value="' + esc(b.title || '') + '"></label>' +
        '<label class="field"><span>Subtítulo</span><input class="bn-sub" type="text" maxlength="60" value="' + esc(b.sub || '') + '"></label>' +
        '<label class="field"><span>Texto do botão (vazio = sem botão)</span><input class="bn-btn" type="text" maxlength="24" value="' + esc(b.btn || '') + '"></label>' +
        '<div class="two">' +
          '<label class="field"><span>Categoria / ao tocar</span><select class="bn-goto">' +
            '<option value="all"' + (b.goto === 'all' || !b.goto ? ' selected' : '') + '>Cardápio (tudo)</option>' +
            catList().map(function (c) {
              return '<option value="' + esc(c.id) + '"' + (b.goto === c.id ? ' selected' : '') + '>' + esc(c.label) + '</option>';
            }).join('') +
          '</select></label>' +
          '<label class="field"><span>Preço como produto (R$)</span><input class="bn-price" type="number" min="0" max="500" step="0.5" inputmode="decimal" value="' + (Number(b.price) || 0) + '"></label>' +
        '</div>' +
        '<label class="field"><span>Nome no cardápio (opcional)</span><input class="bn-pname" type="text" maxlength="60" value="' + esc(b.pname || '') + '" placeholder="Ex.: Combo Casal"></label>' +
        '<p class="fee-hint" style="margin:0">Preço acima de R$ 0 = o banner também vira um produto comprável na categoria escolhida. Em R$ 0 ele é só banner.</p>' +
      '</div>';
    }).join('');
  }

  $('#addBanner').addEventListener('click', function () {
    var list = readBanners();
    if (list.length >= 6) { toast('Máximo de 6 banners'); return; }
    list.push({ tag: '', title: '', off: '', sub: '', btn: '', pname: '', img: '', active: true, goto: 'all', price: 0, ar: 0 });
    renderBanners(list);
  });

  $('#bannerList').addEventListener('click', function (e) {
    var del = e.target.closest('.bn-del');
    if (!del) return;
    var list = readBanners();
    var rows = $$('#bannerList .bn-row');
    var idx = rows.indexOf(del.closest('.bn-row'));
    if (idx > -1) list.splice(idx, 1);
    renderBanners(list);
  });

  $('#bannerList').addEventListener('change', function (e) {
    var f = e.target.closest('.bn-file');
    if (!f) return;
    var file = f.files && f.files[0];
    f.value = '';
    if (!file) return;
    var row = f.closest('.bn-row');
    uploadFile(file, function (path, ar) {
      row.setAttribute('data-img', path);
      if (ar > 0) row.setAttribute('data-ar', String(Math.round(ar * 1000) / 1000));
      var box = $('.bn-img', row);
      var img = $('.bn-img img', row);
      if (!img) {
        img = document.createElement('img');
        img.alt = '';
        box.insertBefore(img, box.firstChild);
        var no = $('.bn-noimg', row);
        if (no) no.remove();
      }
      img.src = imgSrc(path);
    });
  });

  /* ---------------- anúncio em pop-up ---------------- */

  function renderPopup(p) {
    p = p && typeof p === 'object' ? p : {};
    $('#ppActive').checked = !!p.active;
    $('#ppTitle').value = p.title || '';
    $('#ppText').value = p.text || '';
    $('#ppBtn').value = p.btn || '';
    $('#ppFreq').value = (p.freq === 'session' || p.freq === 'always') ? p.freq : 'day';

    var goto = p.goto || 'all';
    var opts = '<option value="all"' + (goto === 'all' ? ' selected' : '') + '>Cardápio (tudo)</option>';
    if (catList().length) {
      opts += '<optgroup label="Categorias">' + catList().map(function (c) {
        return '<option value="' + esc(c.id) + '"' + (goto === c.id ? ' selected' : '') + '>' +
          esc(c.label) + '</option>';
      }).join('') + '</optgroup>';
    }
    var prods = state.products || [];
    if (prods.length) {
      opts += '<optgroup label="Produtos">' + prods.map(function (pr) {
        return '<option value="p:' + esc(pr.id) + '"' + (goto === 'p:' + pr.id ? ' selected' : '') + '>' +
          esc(pr.name) + '</option>';
      }).join('') + '</optgroup>';
    }
    $('#ppGoto').innerHTML = opts;
    renderPopupImg(p.img || '');
  }

  function renderPopupImg(path) {
    var img = $('#ppImg');
    var no = $('#ppNoImg');
    $('#popupBox').setAttribute('data-img', path || '');
    if (path) {
      img.src = imgSrc(path);
      img.hidden = false;
      no.hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      no.hidden = false;
    }
  }

  function readPopup() {
    return {
      active: $('#ppActive').checked,
      title: $('#ppTitle').value.trim(),
      text: $('#ppText').value.trim(),
      btn: $('#ppBtn').value.trim(),
      goto: $('#ppGoto').value || 'all',
      freq: $('#ppFreq').value,
      img: $('#popupBox').getAttribute('data-img') || ''
    };
  }

  $('#ppFile').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    uploadFile(file, function (path) {
      renderPopupImg(path);
      toast('Imagem do pop-up atualizada');
    });
  });

  var DEFAULT_EXTRAS = [
    { id: 'vela', label: 'Vela de aniversário', price: 0 },
    { id: 'choco', label: 'Chocolate extra', price: 8 },
    { id: 'morango', label: 'Morangos frescos', price: 12 },
    { id: 'cartao', label: 'Cartãozinho', price: 0 },
    { id: 'presente', label: 'Embalagem de presente', price: 5 }
  ];

  var DEFAULT_SIZES = [
    { id: 'p', label: 'Pequeno · 12 fatias', extra: 0 },
    { id: 'm', label: 'Médio · 20 fatias', extra: 40 },
    { id: 'g', label: 'Grande · 30 fatias', extra: 80 }
  ];

  function sizesList() {
    var sz = state.store.sizes;
    return Array.isArray(sz) ? sz : DEFAULT_SIZES.slice();
  }

  function rowsSizes() {
    return $$('#sizeList .coupon-row').map(function (row) {
      return {
        id: row.getAttribute('data-id') || '',
        label: $('.code', row).value.trim(),
        extra: Math.max(0, parseFloat($('.pct', row).value) || 0)
      };
    });
  }

  function readSizes() {
    return rowsSizes().filter(function (s) { return s.label; });
  }

  function renderSizes() {
    var box = $('#sizeList');
    var list = sizesList();
    if (!list.length) {
      box.innerHTML = '<p class="hint" style="color:var(--muted);font-size:13px;margin:0">Nenhum tamanho — a ficha do produto fica sem tamanhos.</p>';
      return;
    }
    box.innerHTML = list.map(function (s) {
      return '<div class="coupon-row" data-id="' + esc(s.id || '') + '">' +
        '<input class="code" type="text" value="' + esc(s.label || '') + '" maxlength="20" placeholder="Ex.: Duplo" aria-label="Nome do tamanho">' +
        '<input class="pct" type="number" min="0" max="500" step="0.5" inputmode="decimal" value="' + (Number(s.extra) || 0) + '" aria-label="Acréscimo do tamanho">' +
        '<span class="unit">R$</span>' +
        '<button type="button" class="del" data-del aria-label="Remover">✕</button>' +
        '</div>';
    }).join('');
  }

  $('#addSize').addEventListener('click', function () {
    var list = rowsSizes();
    if (list.length >= 6) { toast('Máximo de 6 tamanhos'); return; }
    list.push({ id: '', label: '', extra: 0 });
    state.store.sizes = list;
    renderSizes();
    var rows = $$('#sizeList .coupon-row');
    var last = rows[rows.length - 1];
    if (last) $('.code', last).focus();
  });

  $('#sizeList').addEventListener('click', function (e) {
    var del = e.target.closest('[data-del]');
    if (!del) return;
    var list = rowsSizes();
    var rows = $$('#sizeList .coupon-row');
    var idx = rows.indexOf(del.closest('.coupon-row'));
    if (idx > -1) list.splice(idx, 1);
    state.store.sizes = list;
    renderSizes();
  });

  function extrasList() {
    var ex = state.store.extras;
    return Array.isArray(ex) ? ex : DEFAULT_EXTRAS.slice();
  }

  function rowsExtras() {
    return $$('#extraList .coupon-row').map(function (row) {
      return {
        id: row.getAttribute('data-id') || '',
        label: $('.code', row).value.trim(),
        price: Math.max(0, parseFloat($('.pct', row).value) || 0)
      };
    });
  }

  function readExtras() {
    return rowsExtras().filter(function (e) { return e.label; });
  }

  function readCats() {
    return rowsCats().filter(function (c) { return c.label; }).map(function (c) {
      return { id: c.id, label: c.label, short: c.short, icon: c.icon };
    });
  }

  function renderExtras() {
    var box = $('#extraList');
    var list = extrasList();
    if (!list.length) {
      box.innerHTML = '<p class="hint" style="color:var(--muted);font-size:13px;margin:0">Nenhum adicional — a ficha do produto fica sem extras.</p>';
      return;
    }
    box.innerHTML = list.map(function (e) {
      return '<div class="coupon-row" data-id="' + esc(e.id || '') + '">' +
        '<input class="code" type="text" value="' + esc(e.label || '') + '" maxlength="30" placeholder="Ex.: Morango extra" aria-label="Nome do adicional">' +
        '<input class="pct" type="number" min="0" max="500" step="0.5" inputmode="decimal" value="' + (Number(e.price) || 0) + '" aria-label="Preço do adicional">' +
        '<span class="unit">R$</span>' +
        '<button type="button" class="del" data-del aria-label="Remover">✕</button>' +
        '</div>';
    }).join('');
  }

  $('#addExtra').addEventListener('click', function () {
    var list = rowsExtras();
    if (list.length >= 12) { toast('Máximo de 12 adicionais'); return; }
    list.push({ id: '', label: '', price: 0 });
    state.store.extras = list;
    renderExtras();
    var rows = $$('#extraList .coupon-row');
    var last = rows[rows.length - 1];
    if (last) $('.code', last).focus();
  });

  $('#extraList').addEventListener('click', function (e) {
    var del = e.target.closest('[data-del]');
    if (!del) return;
    var list = rowsExtras();
    var rows = $$('#extraList .coupon-row');
    var idx = rows.indexOf(del.closest('.coupon-row'));
    if (idx > -1) list.splice(idx, 1);
    state.store.extras = list;
    renderExtras();
  });

  /* ---------------- categorias ---------------- */

  function renderCategoriesSection() {
    catsDirty = false;
    renderCats();
  }

  function renderCats(list) {
    var box = $('#catList');
    if (!box) return;
    if (iconPickRow) closeIconPicker();
    var items = Array.isArray(list) ? list : catList();
    box.innerHTML = items.map(function (c, i) {
      return '<div class="coupon-row cat-row" data-id="' + esc(c.id || '') + '">' +
        '<span class="cat-move">' +
          '<button type="button" class="mv" data-move="up"' + (i === 0 ? ' disabled' : '') + ' aria-label="Mover para cima" title="Mover para cima">▲</button>' +
          '<button type="button" class="mv" data-move="down"' + (i === items.length - 1 ? ' disabled' : '') + ' aria-label="Mover para baixo" title="Mover para baixo">▼</button>' +
        '</span>' +
        '<input class="code cat-name" type="text" maxlength="30" value="' + esc(c.label || '') + '" placeholder="Ex.: Salgados" aria-label="Nome da categoria">' +
        '<input class="pct cat-short" type="text" maxlength="12" value="' + esc(c.short || '') + '" placeholder="Abrev." aria-label="Abreviação para os botões">' +
        '<input class="cat-emoji" type="hidden" value="' + esc(c.icon || '') + '">' +
        '<button type="button" class="cat-ico-btn" data-pick aria-label="Escolher ícone da categoria" title="' +
          esc(CAT_ICON_NAMES[c.icon] || 'Escolher ícone') + '">' + catIconBtnInner(c.icon || '') + '</button>' +
        '<button type="button" class="del" data-del aria-label="Excluir categoria">✕</button>' +
        '</div>';
    }).join('') || '<p class="fee-hint" style="margin:0">Nenhuma categoria — o app mostra só a lista completa.</p>';
  }

  $('#addCat').addEventListener('click', function () {
    var list = rowsCats();
    if (list.length >= 14) { toast('Máximo de 14 categorias'); return; }
    catsDirty = true;
    list.push({ id: '', label: '', short: '', icon: '' });
    state.store.categories = list;
    renderCats(list);
    var rows = $$('#catList .cat-row');
    var last = rows[rows.length - 1];
    if (last) $('.cat-name', last).focus();
  });

  $('#catList').addEventListener('input', function () { catsDirty = true; });

  /* seletor de ícone com as fotos (modal em grade) */
  var iconPickRow = null;

  function openIconPicker(row) {
    var cur = ($('.cat-emoji', row) || {}).value || '';
    $('#catIconGrid').innerHTML = CAT_ICON_GROUPS.map(function (g) {
      return '<div class="icon-group"><p class="icon-group-t">' + esc(g.label) + '</p><div class="icon-tiles">' +
        g.icons.map(function (e) {
          var url = catIconUrl(e);
          var inner = url
            ? '<img src="' + url + '" alt="" loading="lazy">'
            : '<span class="emoji">' + e + '</span>';
          return '<button type="button" class="icon-tile' + (e === cur ? ' is-on' : '') +
            '" data-icon="' + esc(e) + '">' + inner +
            '<span class="icon-name">' + esc(CAT_ICON_NAMES[e] || e) + '</span></button>';
        }).join('') + '</div></div>';
    }).join('');
    iconPickRow = row;
    $('#catIconModal').hidden = false;
    var on = $('.icon-tile.is-on', $('#catIconGrid'));
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }

  function closeIconPicker() {
    var m = $('#catIconModal');
    if (m) m.hidden = true;
    iconPickRow = null;
  }

  function applyCatIcon(val) {
    if (!iconPickRow) return;
    var hidden = $('.cat-emoji', iconPickRow);
    var btn = $('[data-pick]', iconPickRow);
    if (hidden) hidden.value = val;
    if (btn) {
      btn.innerHTML = catIconBtnInner(val);
      btn.title = CAT_ICON_NAMES[val] || 'Escolher ícone';
    }
    catsDirty = true;
    closeIconPicker();
  }

  $('#catList').addEventListener('click', function (e) {
    var pick = e.target.closest('[data-pick]');
    if (pick) { openIconPicker(pick.closest('.cat-row')); return; }
    var mv = e.target.closest('[data-move]');
    if (!mv || mv.disabled) return;
    var list = rowsCats();
    var rows = $$('#catList .cat-row');
    var idx = rows.indexOf(mv.closest('.cat-row'));
    var to = idx + (mv.getAttribute('data-move') === 'up' ? -1 : 1);
    if (idx < 0 || to < 0 || to >= list.length) return;
    var tmp = list[idx]; list[idx] = list[to]; list[to] = tmp;
    catsDirty = true;
    state.store.categories = list;
    renderCats(list);
  });

  $('#catIconGrid').addEventListener('click', function (e) {
    var tile = e.target.closest('[data-icon]');
    if (tile) applyCatIcon(tile.getAttribute('data-icon'));
  });
  $('#catIconNone').addEventListener('click', function () { applyCatIcon(''); });
  $('#catIconX').addEventListener('click', closeIconPicker);
  $('#catIconDone').addEventListener('click', closeIconPicker);
  $('#catIconModal').addEventListener('click', function (e) {
    if (e.target === $('#catIconModal')) closeIconPicker();
  });

  $('#catList').addEventListener('click', function (e) {
    var del = e.target.closest('[data-del]');
    if (!del) return;
    var row = del.closest('.cat-row');
    var id = row.getAttribute('data-id');
    if (id) {
      var used = state.products.filter(function (p) { return p.cat === id; });
      if (used.length) {
        toast(used.length + ' produto(s) usam esta categoria — troque a categoria deles antes de excluir');
        return;
      }
    }
    catsDirty = true;
    var list = rowsCats();
    var rows = $$('#catList .cat-row');
    var idx = rows.indexOf(row);
    if (idx > -1) list.splice(idx, 1);
    state.store.categories = list;
    renderCats(list); /* sem a lista, o catsDirty releria o DOM e a linha voltaria */
  });

  /* ---------------- mais pedidos ---------------- */

  function popularSel() {
    var p = state.store.popular;
    return Array.isArray(p) ? p.slice() : [];
  }

  function soldRank() {
    var sold = {};
    state.orders.forEach(function (o) {
      (o.items || []).forEach(function (it) {
        if (!it.pid) return;
        sold[it.pid] = (sold[it.pid] || 0) + (Number(it.qty) || 0);
      });
    });
    return Object.keys(sold).sort(function (a, b) { return sold[b] - sold[a]; });
  }

  function renderPopularPick() {
    var box = $('#popularPick');
    var sel = popularSel();
    var prod = state.products.filter(function (p) { return p.active !== false; });
    if (!prod.length) {
      box.innerHTML = '<p class="hint" style="color:var(--muted);font-size:13px;margin:0">Nenhum produto ativo no cardápio.</p>';
      $('#popularAuto').textContent = '';
      return;
    }
    box.innerHTML = prod.map(function (p) {
      var i = sel.indexOf(p.id);
      return '<button type="button" class="pop-chip' + (i > -1 ? ' is-on' : '') + '" data-pop="' + esc(p.id) + '">' +
        (i > -1 ? '<b>' + (i + 1) + '</b>' : '') + esc(p.name) + '</button>';
    }).join('');
    var auto = soldRank().filter(function (id) {
      return sel.indexOf(id) < 0 && prod.some(function (p) { return p.id === id; });
    }).slice(0, 3).map(function (id) {
      for (var i = 0; i < prod.length; i++) if (prod[i].id === id) return prod[i].name;
      return '';
    });
    $('#popularAuto').innerHTML = auto.length
      ? 'Completando sozinho pelos mais vendidos: <b>' + auto.map(esc).join('</b>, <b>') + '</b>.'
      : 'Ainda sem vendas registradas — os demais entram na ordem do cardápio.';
  }

  $('#popularPick').addEventListener('click', function (e) {
    var chip = e.target.closest('[data-pop]');
    if (!chip) return;
    var id = chip.getAttribute('data-pop');
    var sel = popularSel();
    var i = sel.indexOf(id);
    if (i > -1) sel.splice(i, 1);
    else if (sel.length >= 6) { toast('Máximo de 6 fixados — o app mostra 6'); return; }
    else sel.push(id);
    state.store.popular = sel;
    renderPopularPick();
  });

  /* ---------------- que tal levar também ---------------- */

  function suggestSel() {
    var p = state.store.suggest;
    return Array.isArray(p) ? p.slice() : [];
  }

  function renderSuggestPick() {
    var box = $('#suggestPick');
    if (!box) return;
    var sel = suggestSel();
    var prod = state.products.filter(function (p) { return p.active !== false; });
    if (!prod.length) {
      box.innerHTML = '<p class="hint" style="color:var(--muted);font-size:13px;margin:0">Nenhum produto ativo no cardápio.</p>';
      $('#suggestAuto').textContent = '';
      return;
    }
    box.innerHTML = prod.map(function (p) {
      var i = sel.indexOf(p.id);
      return '<button type="button" class="pop-chip' + (i > -1 ? ' is-on' : '') + '" data-sug="' + esc(p.id) + '">' +
        (i > -1 ? '<b>' + (i + 1) + '</b>' : '') + esc(p.name) + '</button>';
    }).join('');
    $('#suggestAuto').innerHTML = sel.length
      ? 'Estes ' + sel.length + ' produtos substituem a escolha automática.'
      : 'Vazio — o app escolhe sozinho: bebidas, sobremesas, porções e combos primeiro.';
  }

  $('#suggestPick').addEventListener('click', function (e) {
    var chip = e.target.closest('[data-sug]');
    if (!chip) return;
    var id = chip.getAttribute('data-sug');
    var sel = suggestSel();
    var i = sel.indexOf(id);
    if (i > -1) sel.splice(i, 1);
    else if (sel.length >= 6) { toast('Máximo de 6 sugestões'); return; }
    else sel.push(id);
    state.store.suggest = sel;
    renderSuggestPick();
  });

  function couponRule(code) {
    var r = (state.store.couponRules || {})[code] || {};
    return {
      active: r.active !== false,
      until: r.until || '',
      maxUses: Number(r.maxUses) || 0,
      uses: Number(r.uses) || 0,
      minOrder: Number(r.minOrder) || 0
    };
  }

  function renderCoupons() {
    var cps = state.store.coupons || {};
    var codes = Object.keys(cps);
    var box = $('#couponList');
    if (!codes.length) {
      box.innerHTML = '<p class="hint" style="color:var(--muted);font-size:13px;margin:0">Nenhum cupom ativo.</p>';
      return;
    }
    box.innerHTML = codes.map(function (code) {
      var r = couponRule(code);
      var usesTxt = r.maxUses
        ? r.uses + ' de ' + r.maxUses + ' usos'
        : (r.uses ? r.uses + ' uso(s) · sem limite' : 'ainda não usado');
      return '<div class="coupon-row' + (r.active ? '' : ' off') + '" data-code="' + esc(code) + '">' +
        '<div class="coupon-main">' +
        '<input class="code" type="text" value="' + esc(code) + '" maxlength="20" aria-label="Código">' +
        '<input class="pct" type="number" min="1" max="90" step="1" inputmode="numeric" value="' + Math.round(cps[code] * 100) + '" aria-label="Percentual">' +
        '<span class="unit">%</span>' +
        '<button type="button" class="del" data-del aria-label="Remover">✕</button>' +
        '</div>' +
        '<div class="coupon-meta">' +
        '<label class="cmeta check"><input class="ca" type="checkbox"' + (r.active ? ' checked' : '') + '> <span>Ativo</span></label>' +
        '<label class="cmeta">Até <input class="until" type="date" value="' + esc(r.until) + '"></label>' +
        '<label class="cmeta">Mínimo R$ <input class="min" type="number" min="0" step="1" inputmode="decimal" value="' + (r.minOrder || '') + '" placeholder="0"></label>' +
        '<label class="cmeta">Limite <input class="max" type="number" min="0" step="1" inputmode="numeric" value="' + (r.maxUses || '') + '" placeholder="∞"></label>' +
        '<span class="cmeta uses">' + usesTxt + '</span>' +
        '</div>' +
        '</div>';
    }).join('');
  }

  // ---------------------------------------------------------------- PDV (balcão)

  var pdv = { cart: [], search: '', pay: 'cash', opt: null };

  function pdvSizes(p) {
    var all = sizesList();
    return Array.isArray(p.sizes)
      ? all.filter(function (s) { return p.sizes.indexOf(s.id) >= 0; })
      : all;
  }

  function pdvExtras(p) {
    var all = extrasList();
    return Array.isArray(p.extras)
      ? all.filter(function (x) { return p.extras.indexOf(x.id) >= 0; })
      : all;
  }

  function pdvVisible() {
    var q = pdv.search.trim().toLowerCase();
    return state.products.filter(function (p) {
      return p.active !== false && (!q || String(p.name || '').toLowerCase().indexOf(q) >= 0);
    });
  }

  function pdvKey(it) {
    return it.pid + '|' + (it.size || '') + '|' + (it.extras || []).slice().sort().join(',');
  }

  function pdvTotals() {
    var sub = 0;
    pdv.cart.forEach(function (it) { sub += it.unit * it.qty; });
    var raw = parseFloat($('#pdvDisc').value) || 0;
    if (raw < 0) raw = 0;
    var disc = $('#pdvDiscType').value === 'pct'
      ? sub * Math.min(100, raw) / 100
      : Math.min(sub, raw);
    disc = Math.round(disc * 100) / 100;
    return { sub: Math.round(sub * 100) / 100, disc: disc, total: Math.round((sub - disc) * 100) / 100 };
  }

  /* Dinheiro no balcão: mostra quanto voltar de troco enquanto o total muda. */
  function syncPdvCash() {
    var box = $('#pdvCashBox');
    var el = $('#pdvChange');
    if (!box || !el) return;
    var isCash = pdv.pay === 'cash';
    box.hidden = !isCash;
    if (!isCash) return;
    var t = pdvTotals();
    var raw = parseFloat($('#pdvCash').value);
    var got = isNaN(raw) ? 0 : Math.round(raw * 100) / 100;
    var diff = Math.round((got - t.total) * 100) / 100;
    var short = got > 0 && diff < 0;
    el.parentNode.classList.toggle('neg', short);
    el.textContent = short ? 'faltam ' + money(-diff) : money(Math.max(0, diff));
  }

  function renderPdv() {
    var grid = $('#pdvGrid');
    if (!grid) return;

    var list = pdvVisible();
    grid.innerHTML = list.length ? list.map(function (p) {
      var out = p.stock === 0;
      return '<button type="button" class="pdv-item' + (out ? ' out' : '') + '" data-pid="' + esc(p.id) + '"' +
        (out ? ' disabled' : '') + '>' +
        '<img src="' + esc(imgSrc(p.img) || '/icons/icon-192.png') + '" alt="" loading="lazy">' +
        '<span class="pdv-name">' + esc(p.name) + '</span>' +
        '<span class="pdv-price">' + money(p.price) +
          (p.stock != null ? ' · ' + (p.stock === 0 ? 'esgotado' : p.stock + ' un') : '') + '</span>' +
        '</button>';
    }).join('') : '<p class="cash-empty">Nenhum produto encontrado.</p>';

    renderPdvCart();
  }

  function renderPdvCart() {
    var box = $('#pdvItems');
    if (!box) return;

    if (!pdv.cart.length) {
      box.innerHTML = '<p class="pdv-empty">Toque nos produtos para montar a venda.</p>';
    } else {
      box.innerHTML = pdv.cart.map(function (it, i) {
        var opts = [];
        if (it.size) opts.push(it.size);
        if (it.extras && it.extras.length) opts = opts.concat(it.extras);
        return '<div class="pdv-line" data-idx="' + i + '">' +
          '<div class="pdv-line-info"><b>' + esc(it.name) + '</b>' +
          (opts.length ? '<small>' + esc(opts.join(' · ')) + '</small>' : '') +
          '<small>' + money(it.unit) + ' cada</small></div>' +
          '<div class="pdv-stepper">' +
            '<button type="button" data-dec aria-label="Menos">−</button><b>' + it.qty + '</b>' +
            '<button type="button" data-inc aria-label="Mais">+</button>' +
          '</div>' +
          '<b class="pdv-line-total">' + money(it.unit * it.qty) + '</b>' +
          '<button type="button" class="pdv-lx" data-rm aria-label="Remover">✕</button>' +
          '</div>';
      }).join('');
    }

    var t = pdvTotals();
    $('#pdvSub').textContent = money(t.sub);
    $('#pdvTotal').textContent = money(t.total);
    $('#pdvFinish').disabled = !pdv.cart.length;
    syncPdvCash();
  }

  function pdvOptUnit() {
    var o = pdv.opt;
    if (!o) return 0;
    var unit = Number(o.p.price) || 0;
    var s = o.sizes[o.sizeIdx];
    if (s) unit += Number(s.extra) || 0;
    o.exs.forEach(function (x, i) { if (o.extras[i]) unit += Number(x.price) || 0; });
    return Math.round(unit * 100) / 100;
  }

  function pdvOptPaint() {
    var o = pdv.opt;
    if (!o) return;
    $('#pdvQty').textContent = o.qty;
    $('#pdvOptPrice').textContent = money(pdvOptUnit() * o.qty);
  }

  function pdvOpen(p) {
    pdv.opt = {
      p: p,
      sizes: pdvSizes(p),
      exs: pdvExtras(p),
      sizeIdx: 0,
      extras: {},
      qty: 1
    };
    $('#pdvModalTitle').textContent = p.name;
    $('#pdvSizes').innerHTML = pdv.opt.sizes.map(function (s, i) {
      return '<button type="button" class="pdv-chip' + (i === 0 ? ' on' : '') + '" data-size="' + i + '">' +
        esc(s.label) + (Number(s.extra) ? ' <small>+' + money(s.extra) + '</small>' : '') + '</button>';
    }).join('');
    $('#pdvExtras').innerHTML = pdv.opt.exs.map(function (x, i) {
      return '<label class="pdv-ex"><input type="checkbox" data-ex="' + i + '"> ' +
        '<span>' + esc(x.label) + '</span>' +
        '<b>' + (Number(x.price) ? '+' + money(x.price) : 'grátis') + '</b></label>';
    }).join('');
    pdvOptPaint();
    $('#pdvModal').hidden = false;
  }

  function pdvCloseOpt() {
    $('#pdvModal').hidden = true;
    pdv.opt = null;
  }

  function pdvAddOpt() {
    var o = pdv.opt;
    if (!o) return;
    var s = o.sizes[o.sizeIdx];
    var labels = o.exs.filter(function (x, i) { return o.extras[i]; })
      .map(function (x) { return x.label; });
    var it = {
      pid: o.p.id, name: o.p.name, img: o.p.img || '',
      unit: pdvOptUnit(), qty: o.qty,
      size: s ? s.label : '', extras: labels
    };
    var key = pdvKey(it);
    var found = null;
    pdv.cart.forEach(function (c) { if (pdvKey(c) === key) found = c; });
    if (found) found.qty = Math.min(50, found.qty + it.qty);
    else pdv.cart.push(it);
    pdvCloseOpt();
    renderPdvCart();
  }

  function pdvFinish() {
    if (!pdv.cart.length) { toast('Adicione itens à venda'); return; }

    /* Dinheiro: confere o valor entregue antes de mandar (o servidor confere de novo). */
    var t = pdvTotals();
    var received = null;
    if (pdv.pay === 'cash') {
      var raw = parseFloat($('#pdvCash').value);
      if (!isNaN(raw)) {
        received = Math.round(raw * 100) / 100;
        if (received < t.total) {
          toast('Faltam ' + money(t.total - received) + ' — o recebido é menor que o total');
          $('#pdvCash').focus();
          return;
        }
      }
    }

    var btn = $('#pdvFinish');
    btn.disabled = true;
    btn.textContent = 'Registrando…';
    api('/api/admin/pdv', {
      method: 'POST',
      body: {
        items: pdv.cart.map(function (it) {
          return { pid: it.pid, qty: it.qty, unit: it.unit, size: it.size, extras: it.extras };
        }),
        discount: parseFloat($('#pdvDisc').value) || 0,
        discountType: $('#pdvDiscType').value,
        pay: pdv.pay,
        received: received,
        name: $('#pdvClient').value.trim()
      }
    }).then(function (d) {
      var o = d.order || {};
      if (o.pay === 'pix' && o.pix) {
        openPdvPix(o);
        toast('Venda #' + o.num + ' aguardando o Pix');
      } else {
        toast('Venda #' + o.num + ' registrada · ' + money(o.total));
        openReceipt(o);
      }
      pdv.cart = [];
      $('#pdvDisc').value = '';
      $('#pdvCash').value = '';
      $('#pdvClient').value = '';
      loadAll();
    }).catch(function (e) {
      toast('Erro na venda: ' + e.message);
    }).then(function () {
      btn.textContent = 'Finalizar venda';
      renderPdvCart();
    });
  }

  /* ---- Pix no balcão: mostra o QR e espera o pagamento cair ---- */

  var pdvPix = null;   /* { num, timer } enquanto o modal está aberto */

  function openPdvPix(order) {
    if (!order || !order.pix) return;
    closePdvPix(true);
    pdvPix = { num: String(order.num), timer: null };
    $('#pdvPixTitle').textContent = 'Pix · venda #' + order.num;
    $('#pdvPixTotal').textContent = money(order.total);
    var qr = order.pix.qr || '';
    var img = $('#pdvPixQr');
    img.hidden = !qr;
    img.src = qr ? 'data:image/png;base64,' + qr : '';
    $('#pdvPixCode').value = order.pix.copy || '';
    $('#pdvPixStatus').textContent = 'Aguardando o pagamento…';
    $('#pdvPixStatus').classList.remove('ok');
    $('#pdvPixPaid').disabled = false;
    $('#pdvPixCancel').disabled = false;
    $('#pdvPixModal').hidden = false;
    pollPdvPix();
  }

  function closePdvPix(keepStatus) {
    if (pdvPix && pdvPix.timer) clearTimeout(pdvPix.timer);
    pdvPix = null;
    $('#pdvPixModal').hidden = true;
    if (!keepStatus) renderOrders();
  }

  function markPdvPixPaid(num) {
    if (!pdvPix) return;
    clearTimeout(pdvPix.timer);
    $('#pdvPixStatus').textContent = 'Pix recebido ✅ Venda concluída';
    $('#pdvPixStatus').classList.add('ok');
    $('#pdvPixPaid').disabled = true;
    $('#pdvPixCancel').disabled = true;
    if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
    toast('Pix recebido · venda #' + num + ' concluída');
    setTimeout(function () {
      closePdvPix();
      loadAll().then(function () {
        var done = state.orders.filter(function (x) { return String(x.num) === String(num); })[0];
        if (done) openReceipt(done);
      });
    }, 1200);
  }

  function pollPdvPix() {
    if (!pdvPix) return;
    var cur = pdvPix;
    api('/api/admin/pdv/' + encodeURIComponent(cur.num)).then(function (d) {
      if (!pdvPix || pdvPix !== cur) return;
      if (d.paid) { markPdvPixPaid(cur.num); return; }
    }).catch(function () { /* sem rede: tenta de novo */ }).then(function () {
      if (!pdvPix || pdvPix !== cur) return;
      if ($('#pdvPixStatus').classList.contains('ok')) return;
      cur.timer = setTimeout(pollPdvPix, 3000);
    });
  }

  $('#pdvPixX').addEventListener('click', function () { closePdvPix(); });
  $('#pdvPixModal').addEventListener('click', function (e) {
    if (e.target === this) closePdvPix();
  });

  $('#pdvPixCopy').addEventListener('click', function () {
    var code = $('#pdvPixCode').value;
    copyText(code).then(function () {
      toast('Código Pix copiado');
    }).catch(function () {
      $('#pdvPixCode').select();
      toast('Selecione e copie o código');
    });
  });

  $('#pdvPixPaid').addEventListener('click', function () {
    if (!pdvPix) return;
    if (!window.confirm('Confirmar que o Pix da venda #' + pdvPix.num + ' foi recebido?')) return;
    var btn = this;
    btn.disabled = true;
    api('/api/admin/pdv/' + encodeURIComponent(pdvPix.num) + '/paid', { method: 'POST' })
      .then(function () { markPdvPixPaid(pdvPix ? pdvPix.num : ''); })
      .catch(function (e) {
        btn.disabled = false;
        toast('Erro: ' + e.message);
      });
  });

  $('#pdvPixCancel').addEventListener('click', function () {
    if (!pdvPix) return;
    var num = pdvPix.num;
    if (!window.confirm('Cancelar a venda #' + num + '? O estoque volta e o Pix é descartado.')) return;
    var btn = this;
    btn.disabled = true;
    api('/api/admin/pdv/' + encodeURIComponent(num) + '/cancel', { method: 'POST' })
      .then(function () {
        closePdvPix(true);
        toast('Venda #' + num + ' cancelada');
        loadAll();
      })
      .catch(function (e) {
        btn.disabled = false;
        toast('Erro: ' + e.message);
      });
  });

  $('#pdvSearch').addEventListener('input', function () {
    pdv.search = this.value;
    renderPdv();
  });

  $('#pdvGrid').addEventListener('click', function (e) {
    var b = e.target.closest('.pdv-item');
    if (!b || b.disabled) return;
    var p = state.products.filter(function (x) { return String(x.id) === b.dataset.pid; })[0];
    if (p) pdvOpen(p);
  });

  $('#pdvItems').addEventListener('click', function (e) {
    var row = e.target.closest('.pdv-line');
    if (!row) return;
    var it = pdv.cart[Number(row.dataset.idx)];
    if (!it) return;
    if (e.target.closest('[data-inc]')) it.qty = Math.min(50, it.qty + 1);
    else if (e.target.closest('[data-dec]')) {
      it.qty -= 1;
      if (it.qty < 1) pdv.cart.splice(pdv.cart.indexOf(it), 1);
    } else if (e.target.closest('[data-rm]')) {
      pdv.cart.splice(pdv.cart.indexOf(it), 1);
    } else return;
    renderPdvCart();
  });

  $('#pdvPay').addEventListener('click', function (e) {
    var b = e.target.closest('[data-pay]');
    if (!b) return;
    pdv.pay = b.dataset.pay;
    $$('#pdvPay button').forEach(function (x) { x.classList.toggle('on', x === b); });
    syncPdvCash();
  });
  $('#pdvCash').addEventListener('input', syncPdvCash);

  $('#pdvDisc').addEventListener('input', renderPdvCart);
  $('#pdvDiscType').addEventListener('change', renderPdvCart);

  $('#pdvClear').addEventListener('click', function () {
    pdv.cart = [];
    $('#pdvDisc').value = '';
    $('#pdvCash').value = '';
    $('#pdvClient').value = '';
    renderPdvCart();
  });

  $('#pdvFinish').addEventListener('click', pdvFinish);

  $('#pdvSizes').addEventListener('click', function (e) {
    var b = e.target.closest('[data-size]');
    if (!b || !pdv.opt) return;
    pdv.opt.sizeIdx = Number(b.dataset.size);
    $$('#pdvSizes .pdv-chip').forEach(function (x) { x.classList.toggle('on', x === b); });
    pdvOptPaint();
  });

  $('#pdvExtras').addEventListener('change', function (e) {
    var i = e.target.getAttribute('data-ex');
    if (i == null || !pdv.opt) return;
    pdv.opt.extras[i] = e.target.checked;
    pdvOptPaint();
  });

  $('#pdvMinus').addEventListener('click', function () {
    if (!pdv.opt) return;
    pdv.opt.qty = Math.max(1, pdv.opt.qty - 1);
    pdvOptPaint();
  });

  $('#pdvPlus').addEventListener('click', function () {
    if (!pdv.opt) return;
    pdv.opt.qty = Math.min(50, pdv.opt.qty + 1);
    pdvOptPaint();
  });

  $('#pdvOptAdd').addEventListener('click', pdvAddOpt);
  $('#pdvOptCancel').addEventListener('click', pdvCloseOpt);
  $('#pdvOptX').addEventListener('click', pdvCloseOpt);

  // ---------------------------------------------------------------- whatsapp
  /* Aba de conexão da ponte bolos-wa: mostra estado, QR que se renova,
     código de pareamento e desconexão — trocar de número é feito daqui. */
  var waTimer = null;

  function waShow(st) {
    var configured = st.configured !== false;
    var connected = !!st.connected;
    $('#waStatus').textContent = !configured
      ? 'Ponte do WhatsApp não configurada no servidor (WA_SERVICE_URL / WA_TOKEN).'
      : connected
        ? '🟢 WhatsApp conectado — os avisos automáticos estão saindo.'
        : '🔴 WhatsApp desconectado — os avisos automáticos não estão saindo.';
    $('#waDisconnected').hidden = !configured || connected;
    $('#waConnected').hidden = !configured || !connected;
    if (connected) {
      var u = String(st.user || '').split('@')[0].split(':')[0].replace(/\D/g, '');
      $('#waUser').textContent = u ? '+' + u : '—';
    }
    var err = $('#waErr');
    var msg = st.lastError || st.error || '';
    err.hidden = !msg;
    err.textContent = msg;
  }

  function waQr() {
    fetch('/api/admin/wa/qr.png', { headers: { 'X-Pin': pin }, cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('sem QR'); return r.blob(); })
      .then(function (b) {
        var img = $('#waQr');
        if (img._u) URL.revokeObjectURL(img._u);
        img._u = URL.createObjectURL(b);
        img.src = img._u;
      })
      .catch(function () {});
  }

  function waPoll() {
    api('/api/admin/wa/status').then(function (st) {
      waShow(st);
      if (st.configured !== false && !st.connected) waQr();
    }).catch(function (e) {
      waShow({ configured: false, error: 'Ponte indisponível: ' + e.message });
    });
  }

  function waStart() {
    waStop();
    waPoll();
    waLoadCfg();
    waTimer = setInterval(function () {
      if (activeTab === 'whatsapp' && !document.hidden) waPoll();
    }, 12000);
  }
  function waStop() { if (waTimer) { clearInterval(waTimer); waTimer = null; } }

  /* Funções automáticas: avisos, "digitando…" e boas-vindas.
     O que é salvo aqui vai para a ponte do WhatsApp (e fica guardado no app). */
  var waCfgLoaded = false;

  function waCfgFieldsOn() {
    var on = $('#waCfgWelcome').checked;
    $('#waCfgText').disabled = !on;
    $('#waCfgLink').disabled = !on;
    var ai = $('#waCfgAi').checked;
    $('#waCfgAiPersona').disabled = !ai;
    $('#waCfgAiName').disabled = !ai;
    $('#waCfgAiOrders').disabled = !ai;
    var voice = ai && $('#waCfgAiVoice').checked;
    $('#waCfgAiVoice').disabled = !ai;
    $('#waCfgVoiceOpts').style.display = voice ? '' : 'none';
    $('#waCfgAiVoiceAlways').disabled = !voice;
    $('#waCfgAiVoiceName').disabled = !voice;
  }

  function waLoadCfg() {
    if (waCfgLoaded) return;
    api('/api/admin/wa/config').then(function (c) {
      waCfgLoaded = true;
      $('#waCfgNotify').checked = c.notify !== false;
      $('#waCfgTyping').checked = c.typing !== false;
      $('#waCfgWelcome').checked = c.welcome !== false;
      $('#waCfgAi').checked = c.aiEnabled !== false;
      $('#waCfgAiOrders').checked = c.aiOrders !== false;
      $('#waCfgAiPersona').value = c.aiPersona || '';
      $('#waCfgAiName').value = c.aiName || '';
      if (c.voiceOptions) {
        var sel = $('#waCfgAiVoiceName');
        sel.innerHTML = '';
        Object.keys(c.voiceOptions).forEach(function (v) {
          var o = document.createElement('option');
          o.value = v;
          o.textContent = c.voiceOptions[v];
          sel.appendChild(o);
        });
      }
      $('#waCfgAiVoiceName').value = c.aiVoiceName || 'pt-BR-FranciscaNeural';
      $('#waCfgAiVoice').checked = !!c.aiVoice;
      $('#waCfgAiVoiceAlways').checked = !!c.aiVoiceAlways;
      $('#waCfgText').value = c.welcomeText || '';
      if (!$('#waCfgLink').value) $('#waCfgLink').value = c.welcomeLink || location.origin;
      waCfgFieldsOn();
    }).catch(function () {});
  }

  $('#waCfgWelcome').addEventListener('change', waCfgFieldsOn);
  $('#waCfgAi').addEventListener('change', waCfgFieldsOn);
  $('#waCfgAiOrders').addEventListener('change', waCfgFieldsOn);
  $('#waCfgAiVoice').addEventListener('change', waCfgFieldsOn);

  $('#waCfgSave').addEventListener('click', function () {
    var out = $('#waCfgOut');
    var btn = this;
    btn.disabled = true;
    out.hidden = false;
    out.textContent = 'Salvando…';
    api('/api/admin/wa/config', {
      method: 'PUT',
      body: {
        notify: $('#waCfgNotify').checked,
        typing: $('#waCfgTyping').checked,
        welcome: $('#waCfgWelcome').checked,
        welcomeText: $('#waCfgText').value,
        welcomeLink: $('#waCfgLink').value,
        aiEnabled: $('#waCfgAi').checked,
        aiOrders: $('#waCfgAiOrders').checked,
        aiPersona: $('#waCfgAiPersona').value,
        aiName: $('#waCfgAiName').value,
        aiVoice: $('#waCfgAiVoice').checked,
        aiVoiceAlways: $('#waCfgAiVoiceAlways').checked,
        aiVoiceName: $('#waCfgAiVoiceName').value
      }
    }).then(function (c) {
      waCfgLoaded = true;
      if (c.synced) {
        out.textContent = 'Salvo e aplicado no WhatsApp ✅';
      } else {
        out.textContent = 'Salvo no painel, mas a ponte do WhatsApp não respondeu — tente salvar de novo em instantes.';
      }
    }).catch(function (e) {
      out.textContent = e.message;
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('#waVoiceTestBtn').addEventListener('click', function () {
    var out = $('#waCfgOut');
    var btn = this;
    btn.disabled = true;
    out.hidden = false;
    out.textContent = 'Gerando o áudio de teste…';
    api('/api/admin/wa/test-voice', { method: 'POST' })
      .then(function (r) {
        out.textContent = 'Áudio de teste enviado para o WhatsApp da loja ✅' +
          (r.voice ? ' (voz: ' + r.voice.replace(/^pt-BR-/, '').replace(/Neural$/, '') + ')' : '') +
          '. Se não chegar em alguns segundos, confira a conexão na aba do WhatsApp.';
      })
      .catch(function (e) { out.textContent = e.message; })
      .then(function () { btn.disabled = false; });
  });

  $('#waResumeBtn').addEventListener('click', function () {
    var out = $('#waCfgOut');
    var btn = this;
    btn.disabled = true;
    out.hidden = false;
    out.textContent = 'Reativando…';
    api('/api/admin/wa/resume', { method: 'POST' })
      .then(function (r) {
        out.textContent = r.resumed
          ? 'IA reativada em ' + r.resumed + ' conversa(s). Ela volta a responder na hora.'
          : 'Nenhuma conversa pausada — a IA já está respondendo.';
      })
      .catch(function (e) { out.textContent = e.message; })
      .then(function () { btn.disabled = false; });
  });

  $('#waPairBtn').addEventListener('click', function () {
    var phone = $('#waPhone').value.replace(/\D/g, '');
    var out = $('#waPairOut');
    if (phone.length < 10) {
      out.hidden = false;
      out.textContent = 'Digite o número com DDD (ex.: 81985801463).';
      return;
    }
    var btn = this;
    btn.disabled = true;
    out.hidden = false;
    out.textContent = 'Gerando código…';
    api('/api/admin/wa/pair', { method: 'POST', body: { phone: phone } })
      .then(function (r) {
        out.innerHTML = 'Código: <b style="font-size:1.3em;letter-spacing:2px">' +
          esc(r.code) + '</b> — no WhatsApp: Aparelhos conectados → Conectar com número de telefone.';
      })
      .catch(function (e) { out.textContent = e.message; })
      .then(function () { btn.disabled = false; });
  });

  $('#waTestBtn').addEventListener('click', function () {
    var out = $('#waTestOut');
    var btn = this;
    btn.disabled = true;
    out.hidden = false;
    out.textContent = 'Enviando…';
    api('/api/admin/wa/test', { method: 'POST' })
      .then(function (r) { out.textContent = 'Mensagem enviada para +' + r.phone + ' ✅'; })
      .catch(function (e) { out.textContent = e.message; })
      .then(function () { btn.disabled = false; });
  });

  $('#waLogoutBtn').addEventListener('click', function () {
    if (!confirm('Desconectar o WhatsApp da loja?\n\nOs avisos automáticos param até conectar de novo.')) return;
    api('/api/admin/wa/logout', { method: 'POST' })
      .then(function () { toast('WhatsApp desconectado'); setTimeout(waPoll, 1500); })
      .catch(function (e) { toast(e.message); });
  });

  // ---------------------------------------------------------------- tabs

  $('#tabs').addEventListener('click', function (e) {
    var b = e.target.closest('.tab');
    if (!b) return;
    setTab(b.dataset.tab);
  });

  /* Menu lateral: no PC o rail recolhe/expande e guarda a preferência;
     no celular o ☰ abre uma gaveta deslizante que fecha ao escolher
     uma aba, tocar no fundo ou apertar Esc. */
  (function sideMenu() {
    var app = $('#app'), tabs = $('#tabs'), btn = $('#sideToggle'), ico = $('#sideToggleIco');
    var openBtn = $('#menuBtn'), scrim = $('#menuScrim');
    if (!app || !tabs) return;

    var isDesktop = window.matchMedia('(min-width: 1000px)');

    var SIDE_KEY = 'bolos.side.min';
    var min = false;
    try { min = localStorage.getItem(SIDE_KEY) === '1'; } catch (e) {}

    function apply(m) {
      min = m;
      app.classList.toggle('side-min', m);
      if (btn) {
        btn.setAttribute('aria-pressed', m ? 'true' : 'false');
        btn.title = m ? 'Expandir menu' : 'Recolher menu';
        btn.setAttribute('aria-label', btn.title);
      }
      if (ico) ico.textContent = m ? '»' : '«';
      try { localStorage.setItem(SIDE_KEY, m ? '1' : '0'); } catch (e) {}
    }
    apply(min);

    function openMenu() {
      app.classList.add('menu-open');
      document.body.classList.add('menu-lock');
      if (openBtn) openBtn.setAttribute('aria-expanded', 'true');
    }
    function closeMenu() {
      app.classList.remove('menu-open');
      document.body.classList.remove('menu-lock');
      if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
    }

    if (openBtn) openBtn.addEventListener('click', openMenu);
    if (scrim) scrim.addEventListener('click', closeMenu);

    /* botão do cabeçalho do menu: recolhe no PC, fecha no celular */
    if (btn) btn.addEventListener('click', function () {
      if (isDesktop.matches) apply(!min); else closeMenu();
    });

    tabs.addEventListener('click', function (e) {
      if (e.target.closest('.tab')) closeMenu();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && app.classList.contains('menu-open')) closeMenu();
    });
    if (isDesktop.addEventListener) isDesktop.addEventListener('change', function (ev) {
      if (ev.matches) closeMenu();
    });
  })();

  /* A aba Loja tem formulários longos; trocar de aba não pode jogar fora o
     que ainda não foi salvo. Marcamos "sujo" ao editar e só descartamos com
     confirmação. Enquanto estiver sujo, não deixamos o recarregamento
     reconstruir a aba por baixo do dono. */
  var lojaDirty = false;

  function setTab(name, skipLoad) {
    if (lojaDirty && name !== 'loja') {
      if (!confirm('Você tem alterações na Loja que ainda não foram salvas.\n\nSair e descartar?')) {
        return;
      }
      lojaDirty = false;
    }
    activeTab = name;
    try { sessionStorage.setItem(TAB_KEY, name); } catch (e) {}
    $$('.tab').forEach(function (b) { b.classList.toggle('is-active', b.dataset.tab === name); });
    $$('.panel').forEach(function (p) { p.hidden = p.id !== 'tab-' + name; });
    window.scrollTo(0, 0);
    if (name === 'whatsapp') waStart(); else waStop();
    if (name === 'loja') setTimeout(function () { if (stOriginMap) stOriginMap.invalidateSize(); }, 60);
    if (name === 'pedidos') pollOrders();
    else if (name === 'loja' && lojaDirty) { /* mantém as edições abertas */ }
    else if (name !== 'whatsapp' && !skipLoad) loadAll();
  }

  // ---------------------------------------------------------------- início

  /* Totais do dia com a mesma regra do Caixa: só conta o dinheiro que
     já entrou (isReceived). "open" são os pedidos de hoje ainda abertos. */
  function todayTotals() {
    var from = periodStart('today');
    var today = state.orders.filter(function (o) {
      return (Number(o.createdAt) || 0) >= from;
    });
    var paid = today.filter(isReceived);
    var revenue = 0, units = 0;
    paid.forEach(function (o) {
      revenue += Number(o.total) || 0;
      (o.items || []).forEach(function (it) { units += Number(it.qty) || 1; });
    });
    return {
      revenue: revenue,
      count: paid.length,
      ticket: paid.length ? revenue / paid.length : 0,
      units: units,
      open: today.length - paid.length
    };
  }

  /* Últimos 7 dias (incluindo hoje), no fuso do aparelho, só com dinheiro
     que já entrou — a mesma regra do Caixa. */
  function weekSeries() {
    var starts = [];
    for (var i = 6; i >= 0; i--) {
      var day = new Date();
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - i);
      starts.push(day);
    }
    var days = starts.map(function (day, i) {
      return {
        date: day,
        today: i === starts.length - 1,
        from: Math.floor(day.getTime() / 1000),
        to: i === starts.length - 1 ? Infinity : Math.floor(starts[i + 1].getTime() / 1000),
        revenue: 0,
        count: 0
      };
    });
    state.orders.forEach(function (o) {
      if (!isReceived(o)) return;
      var at = Number(o.createdAt) || 0;
      for (var i = 0; i < days.length; i++) {
        if (at >= days[i].from && at < days[i].to) {
          days[i].revenue += Number(o.total) || 0;
          days[i].count++;
          break;
        }
      }
    });
    return days;
  }

  function moneyShort(v) {
    if (v >= 1000) return 'R$ ' + String((v / 1000).toFixed(1)).replace('.', ',') + 'k';
    return 'R$ ' + Math.round(v);
  }

  function dashOrderCard(o) {
    var st = Math.min(4, Math.max(1, Number(o.status) || 1));
    var labels = o.mode === 'pickup' ? STATUS_PICKUP : STATUS;
    var next = Math.min(4, st + 1);
    var when = o.createdAt
      ? new Date(o.createdAt * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      : (o.time || '—');
    var items = (o.items || []).map(function (it) {
      return '<li><span>' + it.qty + '× ' + esc(it.name) + '</span><b>' + money(it.unit * it.qty) + '</b></li>';
    }).join('');
    var wa = waLink(o);
    var steps = '';
    for (var s = 1; s <= 4; s++) steps += '<i' + (s <= st ? ' class="on"' : '') + '></i>';
    return '<article class="dash-ord" data-num="' + esc(o.num) + '">' +
      '<div class="dash-ord-head">' +
        '<div class="dash-ord-who"><b>#' + esc(o.num) + '</b>' +
          (o.name ? ' <span>' + esc(o.name) + '</span>' : '') +
          ' <small>' + when + '</small>' +
          (o.mode === 'pickup' ? ' <small class="pickup-tag">🏪 Retirada</small>' : '') +
          (o.scheduled ? ' <small class="sched-tag">📅 ' + esc(fmtSched(o.scheduled)) + '</small>' : '') +
        '</div>' +
        '<span class="dash-ord-total">' + money(o.total) + '</span>' +
      '</div>' +
      '<div class="dash-steps" aria-hidden="true">' + steps + '</div>' +
      (items ? '<ul class="order-items">' + items + '</ul>' : '') +
      '<div class="dash-ord-foot">' +
        '<span class="dash-ord-stage">' + esc(labels[st - 1]) + '</span>' +
        (st < 4
          ? '<button type="button" class="btn solid small" data-status="' + next + '">' + esc(labels[next - 1]) + ' →</button>'
          : '<span class="dash-ord-done">✓ Concluído</span>') +
        (wa ? '<a class="dash-ord-wa" href="' + wa + '" target="_blank" rel="noopener" aria-label="Avisar no WhatsApp">💬</a>' : '') +
      '</div>' +
      '</article>';
  }

  function renderDashboard() {
    var sub = $('#dashSub');
    if (!sub) return;

    var active = state.orders.filter(function (o) {
      return !pixPending(o) && o.channel !== 'pdv' && Number(o.status) < 4;
    }).sort(function (a, b) {
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
    var pixList = state.orders.filter(pixPending);

    var d = new Date();
    var when = d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
    var greet = d.getHours() < 12 ? 'Bom dia!' : d.getHours() < 18 ? 'Boa tarde!' : 'Boa noite!';
    sub.textContent = greet + ' ' + when.charAt(0).toUpperCase() + when.slice(1) + ' · ' +
      (active.length
        ? active.length + (active.length === 1 ? ' pedido em andamento' : ' pedidos em andamento')
        : 'tudo em dia');

    var t = todayTotals();
    var week = weekSeries();
    var yest = week[5];

    /* comparação com ontem: seta verde/vermelha em vez de número solto */
    var revHint = 'dinheiro que já entrou';
    if (yest && yest.revenue > 0) {
      var pct = Math.round((t.revenue - yest.revenue) / yest.revenue * 100);
      revHint = pct === 0
        ? '<em class="kpi-trend">= ontem</em>'
        : '<em class="kpi-trend ' + (pct > 0 ? 'up' : 'down') + '">' +
          (pct > 0 ? '▲' : '▼') + ' ' + Math.abs(pct) + '%</em> vs ontem';
    }
    var ordHint = t.open ? t.open + ' ainda em aberto' : 'todos recebidos';
    if (yest && yest.count > 0) {
      var dif = t.count - yest.count;
      ordHint = dif === 0
        ? '<em class="kpi-trend">= ontem</em>'
        : '<em class="kpi-trend ' + (dif > 0 ? 'up' : 'down') + '">' +
          (dif > 0 ? '+' : '−') + Math.abs(dif) + '</em> vs ontem';
    }

    var kbox = $('#dashKpis');
    if (kbox) {
      kbox.innerHTML = [
        kpi('Faturamento recebido', money(t.revenue), revHint, '', 'is-hero'),
        kpi('Pedidos recebidos', String(t.count), ordHint, '🧾'),
        kpi('Ticket médio', money(t.ticket), 'por pedido recebido', '📈'),
        kpi('Itens vendidos', String(t.units), 'unidades hoje', '🍰')
      ].join('');
    }

    var chart = $('#dashChart');
    if (chart) {
      var total = week.reduce(function (s, w) { return s + w.revenue; }, 0);
      var best = week.slice().sort(function (a, b) { return b.revenue - a.revenue; })[0];
      var wsum = $('#dashWeekSum');
      if (wsum) {
        wsum.textContent = money(total) + ' nos últimos 7 dias' +
          (best && best.revenue > 0 && !best.today
            ? ' · melhor dia: ' + best.date.toLocaleDateString('pt-BR', { weekday: 'long' })
            : '');
      }
      var max = Math.max.apply(null, week.map(function (w) { return w.revenue; }).concat([1]));
      chart.innerHTML = week.map(function (w) {
        var pct = w.revenue ? Math.max(6, Math.round(w.revenue / max * 76)) : 2;
        var lab = w.today ? 'hoje' : w.date.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
        var title = w.date.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'numeric' }) +
          ' · ' + money(w.revenue) + ' · ' + w.count + (w.count === 1 ? ' pedido' : ' pedidos');
        return '<div class="dcol' + (w.revenue ? ' has' : '') + (w.today ? ' is-today' : '') +
          '" title="' + esc(title) + '">' +
          (w.revenue ? '<span class="dval">' + moneyShort(w.revenue) + '</span>' : '') +
          '<i class="dbar" style="height:' + pct + '%"></i>' +
          '<span class="dlab">' + lab + '</span></div>';
      }).join('');
    }

    var obox = $('#dashOrders');
    if (obox) {
      var shown = active.slice(0, 6);
      obox.innerHTML = shown.length
        ? shown.map(dashOrderCard).join('') +
          (active.length > shown.length
            ? '<button type="button" class="dash-more" data-qa="pedidos">+' +
              (active.length - shown.length) + ' em Pedidos →</button>'
            : '')
        : '<div class="empty-state dash-empty"><div class="ico">✅</div><b>Nada para fazer agora</b>' +
          '<small>Os pedidos novos aparecem aqui sozinhos.</small></div>';
    }

    var pbox = $('#dashPix');
    if (pbox) {
      pbox.hidden = !pixList.length;
      pbox.textContent = pixList.length
        ? '⏳ ' + pixList.length + (pixList.length === 1 ? ' pedido aguardando' : ' pedidos aguardando') + ' Pix · ver'
        : '';
    }

    var sbox = $('#dashStock');
    if (sbox) {
      var all = state.products || [];
      var act = all.filter(function (p) { return p.active !== false; });
      var pinfo = $('#dashProdInfo');
      if (pinfo) {
        pinfo.textContent = all.length + (all.length === 1 ? ' produto cadastrado' : ' produtos cadastrados') +
          (act.length !== all.length ? ' · ' + act.length + ' ativo' + (act.length === 1 ? '' : 's') : '');
      }
      var low = act.filter(function (p) {
        return p.stock != null && p.stock <= 5;
      }).sort(function (a, b) { return (a.stock || 0) - (b.stock || 0); });
      var sShown = low.slice(0, 6);
      sbox.innerHTML = sShown.length
        ? sShown.map(function (p) {
            var out = p.stock === 0;
            var tag = out
              ? '<span class="dash-tag out">Esgotado</span>'
              : '<span class="dash-tag low">Restam ' + p.stock + '</span>';
            var fill = out ? 100 : Math.round(Math.min(1, (Number(p.stock) || 0) / 5) * 100);
            return '<div class="dash-row"><div class="dash-row-main"><b>' + esc(p.name) + '</b>' +
              '<span class="dash-meter' + (out ? ' out' : '') + '">' +
              '<i style="width:' + fill + '%"></i></span></div>' + tag + '</div>';
          }).join('') +
          (low.length > sShown.length
            ? '<button type="button" class="dash-more" data-qa="estoque">+' +
              (low.length - sShown.length) + ' em Estoque →</button>'
            : '')
        : '<div class="empty-state dash-empty"><div class="ico">📦</div><b>Estoque em dia</b>' +
          '<small>Nenhum item acabando.</small></div>';
    }
  }

  /* muda a etapa de um pedido (usado na aba Pedidos e no Início) */
  function setOrderStatus(num, status) {
    return api('/api/admin/orders/' + encodeURIComponent(num), { method: 'PUT', body: { status: status } })
      .then(function (d) {
        state.orders = state.orders.map(function (o) {
          return String(o.num) === String(num) ? d.order : o;
        });
        renderOrders();
        renderDashboard();
        renderCash();
        toast('Pedido #' + num + ' → ' + (d.order && d.order.mode === 'pickup' ? STATUS_PICKUP : STATUS)[status - 1]);
      })
      .catch(function (err) { toast(err.message); });
  }

  $('#dashOrders').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-status]');
    if (!btn) return;
    var card = btn.closest('.dash-ord');
    if (!card) return;
    btn.disabled = true;
    setOrderStatus(card.dataset.num, parseInt(btn.dataset.status, 10));
  });

  /* atalhos do Início: "Ver todos", "Gerenciar", ações rápidas e Pix */
  $('#tab-inicio').addEventListener('click', function (e) {
    var go = e.target.closest('[data-qa]');
    if (!go) return;
    var qa = go.getAttribute('data-qa');
    if (qa === 'product') { $('#newProduct').click(); return; }
    if (qa === 'live') { window.open('/pedidos/', '_blank'); return; }
    if (qa) setTab(qa);
  });

  // ---------------------------------------------------------------- caixa

  $('#periodChips').addEventListener('click', function (e) {
    var b = e.target.closest('.pchip');
    if (!b) return;
    cashPeriod = b.getAttribute('data-period');
    $$('.pchip').forEach(function (c) { c.classList.toggle('is-on', c === b); });
    renderCash();
  });

  function periodStart(p) {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    var t = Math.floor(d.getTime() / 1000);
    if (p === 'today') return t;
    if (p === 'week') return t - 6 * 86400;
    if (p === 'month') return t - 29 * 86400;
    return 0;
  }

  /* Dinheiro que já entrou: Pix confirmado (app ou PDV) ou pedido do app
     entregue com pagamento na entrega (dinheiro/cartão). Pix do balcão em
     aberto e pedidos ainda não entregues ficam de fora do faturamento. */
  function isReceived(o) {
    if (o.paid) return true;
    if (o.channel === 'pdv') return false;
    return Number(o.status) >= 4 && o.pay !== 'pix';
  }

  function renderCash() {
    var box = $('#kpis');
    if (!box) return;

    var from = periodStart(cashPeriod);
    var inPeriod = state.orders.filter(function (o) {
      return (Number(o.createdAt) || 0) >= from;
    });
    var list = inPeriod.filter(isReceived).sort(function (a, b) {
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
    var open = inPeriod.filter(function (o) { return !isReceived(o); });
    var openRev = open.reduce(function (s, o) { return s + (Number(o.total) || 0); }, 0);

    var revenue = 0, fees = 0, units = 0, items = {};
    var pay = { pix: 0, card: 0, cash: 0 };
    var pending = open.length;
    var balcaoRev = 0, balcaoN = 0, appRev = 0, appN = 0;

    list.forEach(function (o) {
      var total = Number(o.total) || 0;
      var sub = Number(o.subtotal);
      if (isNaN(sub)) {
        sub = 0;
        (o.items || []).forEach(function (it) { sub += (Number(it.unit) || 0) * (Number(it.qty) || 1); });
      }
      revenue += total;
      fees += Math.max(0, total - sub);
      if (o.channel === 'pdv') { balcaoRev += total; balcaoN++; }
      else { appRev += total; appN++; }

      var k = pay[o.pay] != null ? o.pay : 'pix';
      pay[k] += total;

      (o.items || []).forEach(function (it) {
        var qty = Number(it.qty) || 1;
        units += qty;
        var name = it.name || '—';
        if (!items[name]) items[name] = { qty: 0, revenue: 0 };
        items[name].qty += qty;
        items[name].revenue += (Number(it.unit) || 0) * qty;
      });
    });

    var tickets = list.length ? revenue / list.length : 0;
    var sold = revenue - fees;

    box.innerHTML = [
      kpi('Faturamento', money(revenue), 'dinheiro recebido'),
      kpi('Produtos', money(sold), 'só os itens'),
      kpi('Entregas', money(fees), 'taxas recebidas'),
      kpi('Pedidos', String(list.length), pending ? pending + ' em aberto' : 'todos recebidos'),
      kpi('Ticket médio', money(tickets), 'por pedido recebido'),
      kpi('Itens vendidos', String(units), 'unidades')
    ].join('');

    var chBox = $('#cashChannels');
    if (chBox) {
      chBox.innerHTML =
        '<span class="ch">🏪 Balcão: <b>' + money(balcaoRev) + '</b> · ' + balcaoN + ' venda(s)</span>' +
        '<span class="ch">📱 App: <b>' + money(appRev) + '</b> · ' + appN + ' pedido(s)</span>' +
        '<span class="ch">⏳ Em aberto: <b>' + money(openRev) + '</b> · ' + pending + ' pedido(s)</span>';
    }

    /* por dia (ou por hora, se for hoje) */
    var buckets = {};
    list.forEach(function (o) {
      var d = new Date((Number(o.createdAt) || 0) * 1000);
      var key = cashPeriod === 'today'
        ? pad(d.getHours()) + 'h'
        : pad(d.getDate()) + '/' + pad(d.getMonth() + 1);
      buckets[key] = (buckets[key] || 0) + (Number(o.total) || 0);
    });

    var keys;
    if (cashPeriod === 'today') {
      keys = [];
      var h0 = new Date().getHours();
      for (var h = 0; h <= h0; h++) keys.push(pad(h) + 'h');
      keys = keys.filter(function (k) { return buckets[k] || k === pad(h0) + 'h'; });
    } else {
      keys = Object.keys(buckets);
      if (cashPeriod === 'week') {
        keys = [];
        for (var i = 6; i >= 0; i--) {
          var dd = new Date(Date.now() - i * 86400000);
          keys.push(pad(dd.getDate()) + '/' + pad(dd.getMonth() + 1));
        }
      }
    }

    var max = Math.max.apply(null, keys.map(function (k) { return buckets[k] || 0; }).concat([1]));
    var bars = keys.length
      ? keys.map(function (k) {
          var v = buckets[k] || 0;
          var pct = Math.round(v / max * 100);
          return '<div class="bar" title="' + k + ' · ' + money(v) + '">' +
            '<i style="height:' + Math.max(v ? 4 : 0, pct) + '%"></i>' +
            '<span>' + k + '</span></div>';
        }).join('')
      : '<p class="cash-empty">Nenhuma venda no período.</p>';
    $('#barsByDay').innerHTML = bars;

    /* pagamento */
    var payTotal = pay.pix + pay.card + pay.cash;
    $('#payBreak').innerHTML = [['pix', 'Pix'], ['card', 'Cartão'], ['cash', 'Dinheiro']].map(function (p) {
      var pct = payTotal ? Math.round(pay[p[0]] / payTotal * 100) : 0;
      return '<div class="pay-row"><div class="pay-line"><b>' + p[1] + '</b>' +
        '<span>' + money(pay[p[0]]) + ' · ' + pct + '%</span></div>' +
        '<div class="pay-bar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('');

    /* mais vendidos */
    var top = Object.keys(items).map(function (name) {
      return { name: name, qty: items[name].qty, revenue: items[name].revenue };
    }).sort(function (a, b) { return b.qty - a.qty; }).slice(0, 6);

    $('#topProducts').innerHTML = top.length
      ? top.map(function (t, i) {
          return '<div class="top-row"><span class="rank">' + (i + 1) + '</span>' +
            '<b>' + esc(t.name) + '</b><span class="qty">' + t.qty + ' un</span>' +
            '<span class="rev">' + money(t.revenue) + '</span></div>';
        }).join('')
      : '<p class="cash-empty">Nenhuma venda no período.</p>';

    renderClose();
  }

  // ---------------------------------------------------------------- fechamento

  /* Resumo do caixa de hoje: vendas em dinheiro, sangrias e o esperado. */
  function cashToday() {
    var t0 = periodStart('today');
    var sales = 0, n = 0;
    state.orders.forEach(function (o) {
      if ((Number(o.createdAt) || 0) >= t0 && isReceived(o) && o.pay === 'cash') {
        sales += Number(o.total) || 0;
        n++;
      }
    });
    var sangria = 0;
    cashLog.forEach(function (c) {
      if (c.type === 'sangria' && (Number(c.at) || 0) >= t0) sangria += Number(c.amount) || 0;
    });
    return { sales: sales, n: n, sangria: sangria, expected: sales - sangria };
  }

  function renderClose() {
    var box = $('#closeSummary');
    if (!box) return;
    var c = cashToday();
    box.innerHTML =
      '<div class="cc-line"><span>Vendas em dinheiro hoje</span><b>' + money(c.sales) + '</b>' +
        '<small>' + c.n + ' venda(s)</small></div>' +
      '<div class="cc-line"><span>Sangrias de hoje</span><b>' + money(c.sangria) + '</b></div>' +
      '<div class="cc-line total"><span>Esperado na gaveta</span><b>' + money(c.expected) + '</b></div>';
    updateCloseDiff();
    renderCashLog();
  }

  function updateCloseDiff() {
    var el = $('#closeDiff');
    if (!el) return;
    var v = parseFloat($('#closeCounted').value);
    var c = cashToday();
    if (isNaN(v)) {
      el.className = 'close-diff';
      el.textContent = 'Digite o dinheiro contado para conferir.';
      return;
    }
    var diff = v - c.expected;
    if (Math.abs(diff) < 0.005) {
      el.className = 'close-diff ok';
      el.textContent = '✓ Caixa bate certinho';
    } else if (diff > 0) {
      el.className = 'close-diff up';
      el.textContent = 'Sobra de ' + money(diff);
    } else {
      el.className = 'close-diff down';
      el.textContent = 'Falta ' + money(-diff);
    }
  }

  function renderCashLog() {
    var box = $('#cashLog');
    if (!box) return;
    var list = (cashLog || []).slice(0, 30);
    if (!list.length) {
      box.innerHTML = '<p class="cash-empty">Nenhuma sangria ou fechamento ainda.</p>';
      return;
    }
    box.innerHTML = list.map(function (c) {
      var d = new Date((Number(c.at) || 0) * 1000);
      var when = pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' ' +
        pad(d.getHours()) + ':' + pad(d.getMinutes());
      if (c.type === 'sangria') {
        return '<div class="cl-row"><span class="cl-ico">↘</span><b>Sangria</b>' +
          '<span class="cl-when">' + when + '</span>' +
          '<span class="cl-amt">−' + money(c.amount) + '</span>' +
          (c.note ? '<span class="cl-note">' + esc(c.note) + '</span>' : '') + '</div>';
      }
      var diff = Number(c.diff) || 0;
      var ok = Math.abs(diff) < 0.005;
      var tag = ok ? '✓ certo' : (diff > 0 ? 'sobra ' + money(diff) : 'falta ' + money(-diff));
      return '<div class="cl-row"><span class="cl-ico">🔒</span><b>Fechamento</b>' +
        '<span class="cl-when">' + when + '</span>' +
        '<span class="cl-amt">' + money(c.counted) + '</span>' +
        '<span class="cl-tag ' + (ok ? 'ok' : (diff > 0 ? 'up' : 'down')) + '">' + tag + '</span>' +
        (c.note ? '<span class="cl-note">' + esc(c.note) + '</span>' : '') + '</div>';
    }).join('');
  }

  function cashPost(body, okMsg) {
    api('/api/admin/cash', { method: 'POST', body: body }).then(function (d) {
      cashLog = [d.entry].concat(cashLog || []);
      renderClose();
      toast(okMsg);
    }).catch(function (e) { toast(e.message); });
  }

  $('#sangriaBtn').addEventListener('click', function () {
    var raw = prompt('Quanto saiu da gaveta (sangria)? Ex.: 150,00');
    if (raw == null) return;
    var v = parseFloat(String(raw).replace(',', '.'));
    if (isNaN(v) || v <= 0) { toast('Valor inválido'); return; }
    var note = prompt('Motivo da sangria (opcional):') || '';
    cashPost({ type: 'sangria', amount: v, note: note },
      'Sangria de ' + money(v) + ' registrada');
  });

  $('#closeBtn').addEventListener('click', function () {
    var c = cashToday();
    var v = parseFloat($('#closeCounted').value);
    if (isNaN(v) || v < 0) {
      toast('Informe o dinheiro contado na gaveta');
      $('#closeCounted').focus();
      return;
    }
    if (!confirm('Fechar o caixa de hoje?\n\nEsperado: ' + money(c.expected) +
                 '\nContado: ' + money(v) + '\nDiferença: ' + money(v - c.expected))) return;
    var d = new Date();
    var day = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    cashPost({
      type: 'fechamento', amount: v, counted: v, expected: c.expected,
      diff: v - c.expected, sales: c.sales, sangria: c.sangria, day: day,
      note: $('#closeNote').value.trim()
    }, 'Caixa de hoje fechado');
    $('#closeCounted').value = '';
    $('#closeNote').value = '';
    updateCloseDiff();
  });

  $('#closeCounted').addEventListener('input', updateCloseDiff);

  /* CSV do período escolhido — abre no Excel/Sheets com ponto e vírgula. */
  function csvNum(n) {
    return (Math.round((Number(n) || 0) * 100) / 100).toFixed(2).replace('.', ',');
  }

  function csvCell(v) {
    v = String(v == null ? '' : v);
    return /[";\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  function exportCashCsv() {
    var from = periodStart(cashPeriod);
    var rows = state.orders.filter(function (o) {
      return (Number(o.createdAt) || 0) >= from && isReceived(o);
    }).sort(function (a, b) {
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
    var lines = [['Data', 'Hora', 'Pedido', 'Canal', 'Cliente', 'Itens', 'Subtotal',
      'Desconto', 'Entrega', 'Total', 'Pagamento', 'Recebido', 'Troco'].join(';')];
    rows.forEach(function (o) {
      var d = new Date((Number(o.createdAt) || 0) * 1000);
      var items = (o.items || []).map(function (it) {
        return (Number(it.qty) || 1) + 'x ' + (it.name || '');
      }).join(', ');
      lines.push([
        pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(),
        pad(d.getHours()) + ':' + pad(d.getMinutes()),
        o.num,
        o.channel === 'pdv' ? 'Balcão' : 'App',
        o.name || '',
        items,
        csvNum(o.subtotal),
        csvNum(o.discount),
        csvNum(o.fee),
        csvNum(o.total),
        PAY[o.pay] || o.pay || '',
        csvNum(o.cashReceived),
        csvNum(o.change)
      ].map(csvCell).join(';'));
    });
    var total = rows.reduce(function (s, o) { return s + (Number(o.total) || 0); }, 0);
    lines.push(['', '', '', '', '', '', '', '', '', '', 'Total', csvNum(total), '']
      .map(csvCell).join(';'));
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    var d = new Date();
    a.download = 'caixa-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    if (!rows.length) toast('Nenhum pedido recebido nesse período');
  }

  $('#cashExport').addEventListener('click', exportCashCsv);

  function kpi(label, value, hint, icon, cls) {
    return '<div class="kpi' + (cls ? ' ' + cls : '') + '">' +
      (icon ? '<i class="kpi-ico" aria-hidden="true">' + icon + '</i>' : '') +
      '<span>' + label + '</span><b>' + value + '</b><small>' + hint + '</small></div>';
  }

  function pad(n) { return String(n).length < 2 ? '0' + n : String(n); }

  // ---------------------------------------------------------------- produtos

  $('#newProduct').addEventListener('click', function () { openProduct('new'); });

  $('#productGrid').addEventListener('click', function (e) {
    var card = e.target.closest('.pcard');
    if (!card) return;
    openProduct(card.dataset.id);
  });

  function openProduct(id) {
    editing = id;
    editingImg = '';
    var isNew = id === 'new';
    var p = isNew
      ? { name: '', cat: (catList()[0] || {}).id || 'bolos', price: '', stock: '', tag: '', time: 'Encomenda · 1 dia', kcal: '', desc: '', active: true, img: '', extras: null }
      : state.products.filter(function (x) { return x.id === id; })[0];

    if (!p) return;

    $('#pModalTitle').textContent = isNew ? 'Novo produto' : 'Editar produto';
    $('#pDelete').hidden = isNew;

    editingImg = p.img || '';
    $('#pmImg').src = editingImg ? imgSrc(editingImg) : '';
    $('#pmImg').style.visibility = editingImg ? 'visible' : 'hidden';
    $('#pmName').value = p.name || '';
    var cats = catList();
    var catSel = $('#pmCat');
    catSel.innerHTML = cats.map(function (c) {
      return '<option value="' + esc(c.id) + '">' + esc(c.label) + '</option>';
    }).join('');
    var pcat = p.cat || (cats[0] && cats[0].id) || 'bolos';
    if (pcat && !cats.some(function (c) { return c.id === pcat; })) {
      catSel.innerHTML += '<option value="' + esc(pcat) + '">' + esc(pcat) + ' (categoria inexistente)</option>';
    }
    catSel.value = pcat;
    $('#pmPrice').value = p.price !== '' && p.price != null ? p.price : '';
    $('#pmStock').value = p.stock != null ? p.stock : '';
    $('#pmTag').value = p.tag || '';
    $('#pmTime').value = p.time || '';
    $('#pmKcal').value = p.kcal || '';
    $('#pmDesc').value = p.desc || '';
    $('#pmActive').checked = p.active !== false;

    var szAll = !Array.isArray(p.sizes);
    $('#pmSizesAll').checked = szAll;
    $('#pmSizesPick').innerHTML = sizesList().map(function (s) {
      var on = szAll || p.sizes.indexOf(s.id) >= 0;
      return '<label class="check"><input type="checkbox" class="pm-sz" value="' + esc(s.id) + '"' + (on ? ' checked' : '') + '> <span>' + esc(s.label) + '</span></label>';
    }).join('') || '<p class="fee-hint" style="margin:0">Nenhum tamanho cadastrado na loja.</p>';
    syncPicks();

    var exAll = !Array.isArray(p.extras);
    $('#pmExtrasAll').checked = exAll;
    var exList = Array.isArray(state.store.extras) ? state.store.extras : DEFAULT_EXTRAS;
    $('#pmExtrasPick').innerHTML = exList.map(function (x) {
      var on = exAll || p.extras.indexOf(x.id) >= 0;
      return '<label class="check"><input type="checkbox" class="pm-ex" value="' + esc(x.id) + '"' + (on ? ' checked' : '') + '> <span>' + esc(x.label) + '</span></label>';
    }).join('') || '<p class="fee-hint" style="margin:0">Nenhum adicional cadastrado na loja.</p>';
    syncPicks();

    $('#pModal').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(function () { $('#pmName').focus(); }, 80);
  }

  function syncPicks() {
    var sz = $('#pmSizesPick'), ex = $('#pmExtrasPick');
    if (sz) sz.hidden = $('#pmSizesAll').checked;
    if (ex) ex.hidden = $('#pmExtrasAll').checked;
  }

  $('#pmSizesAll').addEventListener('change', syncPicks);
  $('#pmExtrasAll').addEventListener('change', syncPicks);

  function closeProduct() {
    $('#pModal').hidden = true;
    document.body.style.overflow = '';
    editing = null;
    editingImg = '';
  }

  $('#pCancel').addEventListener('click', closeProduct);
  $('#pCancelX').addEventListener('click', closeProduct);
  $('#pModal').addEventListener('click', function (e) {
    if (e.target === $('#pModal')) closeProduct();
  });

  $('#pmClearImg').addEventListener('click', function () {
    editingImg = '';
    $('#pmImg').src = '';
    $('#pmImg').style.visibility = 'hidden';
  });

  $('#pSave').addEventListener('click', function () {
    var name = $('#pmName').value.trim();
    if (!name) { toast('Dê um nome ao produto'); $('#pmName').focus(); return; }

    var extras = $('#pmExtrasAll').checked ? null : $$('#pmExtrasPick .pm-ex').filter(function (c) {
      return c.checked;
    }).map(function (c) { return c.value; });
    var sizes = $('#pmSizesAll').checked ? null : $$('#pmSizesPick .pm-sz').filter(function (c) {
      return c.checked;
    }).map(function (c) { return c.value; });

    var body = {
      name: name,
      cat: $('#pmCat').value,
      price: parseFloat($('#pmPrice').value) || 0,
      stock: $('#pmStock').value.trim() === '' ? null : Math.max(0, parseInt($('#pmStock').value, 10) || 0),
      tag: $('#pmTag').value.trim(),
      time: $('#pmTime').value.trim(),
      kcal: parseInt($('#pmKcal').value, 10) || 0,
      desc: $('#pmDesc').value.trim(),
      active: $('#pmActive').checked,
      extras: extras,
      sizes: sizes,
      img: editingImg
    };

    var btn = $('#pSave');
    btn.disabled = true;
    var req = editing === 'new'
      ? api('/api/admin/products', { method: 'POST', body: body })
      : api('/api/admin/products/' + encodeURIComponent(editing), { method: 'PUT', body: body });

    req.then(function (d) {
      var p = d.product;
      if (editing === 'new') state.products.push(p);
      else {
        state.products = state.products.map(function (x) { return x.id === p.id ? p : x; });
      }
      renderProducts();
      renderStock();
      renderDashboard();
      closeProduct();
      toast('Produto salvo');
    }).catch(function (e) {
      toast(e.message);
    }).then(function () { btn.disabled = false; });
  });

  $('#pDelete').addEventListener('click', function () {
    if (!editing || editing === 'new') return;
    var p = state.products.filter(function (x) { return x.id === editing; })[0];
    if (!confirm('Excluir “' + (p ? p.name : 'produto') + '” do cardápio?')) return;
    api('/api/admin/products/' + encodeURIComponent(editing), { method: 'DELETE' }).then(function () {
      state.products = state.products.filter(function (x) { return x.id !== editing; });
      renderProducts();
      renderStock();
      renderDashboard();
      closeProduct();
      toast('Produto excluído');
    }).catch(function (e) { toast(e.message); });
  });

  // upload de foto do produto
  $('#pmFile').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    uploadFile(file, function (path) {
      editingImg = path;
      $('#pmImg').src = imgSrc(path);
      $('#pmImg').style.visibility = 'visible';
    });
    e.target.value = '';
  });

  // ---------------------------------------------------------------- estoque

  function queueStockSave(id, value) {
    clearTimeout(stockTimers[id]);
    stockTimers[id] = setTimeout(function () {
      api('/api/admin/products/' + encodeURIComponent(id), { method: 'PUT', body: { stock: value } })
        .then(function (d) {
          var p = state.products.filter(function (x) { return x.id === id; })[0];
          if (p) p.stock = d.product.stock;
          updateStockLabels();
        })
        .catch(function (e) { toast(e.message); });
    }, 400);
  }

  $('#stockList').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-step]');
    if (!btn) return;
    var row = btn.closest('.srow');
    var input = $('input[type=number]', row);
    var cur = input.value === '' ? 0 : (parseInt(input.value, 10) || 0);
    var next = Math.max(0, cur + parseInt(btn.dataset.step, 10));
    input.value = next;
    $('[data-inf]', row).checked = false;
    var p = state.products.filter(function (x) { return x.id === row.dataset.id; })[0];
    if (p) p.stock = next;
    updateStockLabels();
    queueStockSave(row.dataset.id, next);
  });

  $('#stockList').addEventListener('change', function (e) {
    var row = e.target.closest('.srow');
    if (!row) return;
    var id = row.dataset.id;

    if (e.target.hasAttribute('data-inf')) {
      var input = $('input[type=number]', row);
      if (e.target.checked) {
        input.value = '';
        queueStockSave(id, null);
      } else {
        if (input.value === '') input.value = 0;
        queueStockSave(id, Math.max(0, parseInt(input.value, 10) || 0));
      }
      var p0 = state.products.filter(function (x) { return x.id === id; })[0];
      if (p0) p0.stock = e.target.checked ? null : Math.max(0, parseInt(input.value, 10) || 0);
      updateStockLabels();
      return;
    }

    if (e.target.type === 'number') {
      var v = e.target.value.trim();
      var val = v === '' ? null : Math.max(0, parseInt(v, 10) || 0);
      var p = state.products.filter(function (x) { return x.id === id; })[0];
      if (p) p.stock = val;
      updateStockLabels();
      queueStockSave(id, val);
    }
  });

  // ---------------------------------------------------------------- pedidos

  $('#refreshOrders').addEventListener('click', function () { pollOrders(); toast('Atualizado'); });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) {}
      document.body.removeChild(ta);
      if (ok) resolve();
      else reject(new Error('não consegui copiar'));
    });
  }

  $('#ordersList').addEventListener('click', function (e) {
    var moreBtn = e.target.closest('[data-omenu]');
    if (moreBtn) {
      var ocard = moreBtn.closest('.order');
      var omenu = ocard ? ocard.querySelector('.order-menu') : null;
      if (!omenu) return;
      var wasOpen = !omenu.hidden;
      closeOrderMenus();
      if (!wasOpen) {
        omenu.hidden = false;
        moreBtn.setAttribute('aria-expanded', 'true');
      }
      return;
    }
    var qrBtn = e.target.closest('[data-pdvpix]');
    if (qrBtn) {
      var qnum = qrBtn.dataset.pdvpix;
      qrBtn.disabled = true;
      api('/api/admin/pdv/' + encodeURIComponent(qnum) + '?qr=1')
        .then(function (d) {
          qrBtn.disabled = false;
          if (d.paid) {
            toast('Essa venda já foi paga');
            loadAll();
            return;
          }
          if (!d.order) { toast('Não consegui carregar o QR'); return; }
          openPdvPix(d.order);
        })
        .catch(function (err) {
          qrBtn.disabled = false;
          toast(err.message);
        });
      return;
    }

    var callBtn = e.target.closest('[data-call]');
    if (callBtn) {
      var cnum = callBtn.dataset.call;
      var ccard = callBtn.closest('.order');
      var cpick = ccard ? ccard.querySelector('[data-cpick]') : null;
      var cid = cpick ? cpick.value : '';
      if (!cid) { toast('Escolha o entregador'); return; }
      callBtn.disabled = true;
      api('/api/admin/orders/' + encodeURIComponent(cnum) + '/call', {
        method: 'POST', body: { courierId: cid }
      }).then(function (d) {
        state.orders.forEach(function (o) {
          if (String(o.num) !== String(cnum)) return;
          o.courier = d.courier;
          o.courierAt = Math.floor(Date.now() / 1000);
          o.courierCalls = (Number(o.courierCalls) || 0) + 1;
        });
        renderOrders();
        var who = (d.courier && d.courier.name) || 'o entregador';
        var msg = '#' + cnum + ' chamado para ' + who;
        if (d.notified) msg += ' — aviso enviado no celular';
        else if (d.waUrl) msg += ' — sem aviso no app; use o WhatsApp';
        toast(msg);
      }).catch(function (err) {
        callBtn.disabled = false;
        toast(err.message);
      });
      return;
    }

    var copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      copyText(copyBtn.dataset.copy)
        .then(function () { toast('Link do motoboy copiado'); })
        .catch(function (err) { toast(err.message); });
      return;
    }

    var rcpBtn = e.target.closest('[data-rcp]');
    if (rcpBtn) {
      var rnum = rcpBtn.dataset.rcp;
      var ro = state.orders.filter(function (x) { return String(x.num) === String(rnum); })[0];
      if (ro) openReceipt(ro);
      else toast('Recarregue a lista para ver esse pedido');
      return;
    }

    var paidBtn = e.target.closest('[data-opaid]');
    if (paidBtn) {
      var pnum = paidBtn.dataset.opaid;
      paidBtn.disabled = true;
      api('/api/admin/orders/' + encodeURIComponent(pnum), { method: 'PUT', body: { paid: true } })
        .then(function (d) {
          state.orders = state.orders.map(function (o) {
            return String(o.num) === String(pnum) ? d.order : o;
          });
          renderOrders();
          renderCash();
          toast('Pedido #' + pnum + ' marcado como pago');
        })
        .catch(function (err) {
          paidBtn.disabled = false;
          toast(err.message);
        });
      return;
    }

    var cancelBtn = e.target.closest('[data-ocancel]');
    if (cancelBtn) { openCancelOrder(cancelBtn.dataset.ocancel); return; }

    var delBtn = e.target.closest('[data-odel]');
    if (delBtn) {
      var dcard = delBtn.closest('.order');
      var dnum = dcard.dataset.num;
      if (!confirm('Apagar o pedido #' + dnum + '?\n\nEle sai do painel e do histórico. Não dá para desfazer.')) return;
      delBtn.disabled = true;
      api('/api/admin/orders/' + encodeURIComponent(dnum), { method: 'DELETE' })
        .then(function () {
          state.orders = state.orders.filter(function (o) { return String(o.num) !== String(dnum); });
          renderOrders();
          toast('Pedido #' + dnum + ' apagado');
        })
        .catch(function (err) {
          delBtn.disabled = false;
          toast(err.message);
        });
      return;
    }

    var btn = e.target.closest('[data-status]');
    if (!btn) return;
    var card = btn.closest('.order');
    var num = card.dataset.num;
    var status = parseInt(btn.dataset.status, 10);
    setOrderStatus(num, status);
  });

  /* menu ⋯ do card: fecha ao escolher uma ação ou ao tocar fora */
  function closeOrderMenus() {
    $$('#ordersList .order-menu').forEach(function (m) { m.hidden = true; });
    $$('#ordersList [data-omenu]').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
  }
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) { closeOrderMenus(); return; }
    if (t.closest('[data-omenu]') || t.closest('.order-menu select')) return;
    if (t.closest('.order-menu')) { setTimeout(closeOrderMenus, 0); return; }
    closeOrderMenus();
  });

  $('#pixPendingList').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-pixcancel]');
    if (!btn) return;
    var num = btn.getAttribute('data-pixcancel');
    if (!confirm('Cancelar o pedido #' + num + '?\n\nO Pix não foi pago. Se ele cair depois, o pedido volta sozinho.')) return;
    btn.disabled = true;
    api('/api/admin/orders/' + encodeURIComponent(num) + '/cancel', { method: 'POST' })
      .then(function () {
        state.orders = state.orders.filter(function (o) { return String(o.num) !== String(num); });
        renderOrders();
        toast('Pedido #' + num + ' cancelado');
      })
      .catch(function (err) {
        btn.disabled = false;
        toast(err.message);
      });
  });

  // filtros e busca da aba Pedidos
  $('#ordChips').addEventListener('click', function (e) {
    var b = e.target.closest('[data-ostatus]');
    if (!b) return;
    ordFilter = b.getAttribute('data-ostatus');
    $$('#ordChips .pchip').forEach(function (c) { c.classList.toggle('is-on', c === b); });
    renderOrders();
  });

  var ordSearchTimer = null;
  $('#ordSearch').addEventListener('input', function (e) {
    clearTimeout(ordSearchTimer);
    var v = e.target.value.trim().toLowerCase();
    ordSearchTimer = setTimeout(function () {
      ordQuery = v;
      renderOrders();
    }, 250);
  });

  // cancelamento com motivo (devolve estoque no servidor e avisa o cliente)
  var cancelNum = null;

  function openCancelOrder(num) {
    cancelNum = String(num);
    $('#cancelNum').textContent = '#' + num;
    $('#cancelReason').value = '';
    $$('#cancelChips [data-reason]').forEach(function (c) { c.classList.remove('is-on'); });
    $('#cancelModal').hidden = false;
    setTimeout(function () { $('#cancelReason').focus(); }, 50);
  }

  function closeCancel() {
    $('#cancelModal').hidden = true;
    cancelNum = null;
  }

  $('#cancelX').addEventListener('click', closeCancel);
  $('#cancelClose').addEventListener('click', closeCancel);

  $('#cancelChips').addEventListener('click', function (e) {
    var c = e.target.closest('[data-reason]');
    if (!c) return;
    var on = !c.classList.contains('is-on');
    $$('#cancelChips [data-reason]').forEach(function (x) { x.classList.remove('is-on'); });
    if (on) {
      c.classList.add('is-on');
      $('#cancelReason').value = c.getAttribute('data-reason');
    }
  });

  $('#cancelOk').addEventListener('click', function () {
    if (!cancelNum) return;
    var num = cancelNum;
    var btn = $('#cancelOk');
    btn.disabled = true;
    api('/api/admin/orders/' + encodeURIComponent(num) + '/cancel', {
      method: 'POST', body: { reason: $('#cancelReason').value.trim() }
    }).then(function (d) {
      state.orders = state.orders.filter(function (o) { return String(o.num) !== num; });
      closeCancel();
      renderOrders();
      renderCash();
      toast('Pedido #' + num + ' cancelado' + (d && d.refund ? ' — devolva o Pix no Mercado Pago' : ''));
    }).catch(function (err) {
      toast(err.message);
    }).then(function () { btn.disabled = false; });
  });

  // ---------------------------------------------------------------- loja

  /* Marca a aba como "com alterações não salvas" (ver setTab). Botões que
     salvam/agem na hora (token do MP, teste de CEP, troca de PIN) ficam de fora. */
  (function () {
    var tab = $('#tab-loja');
    /* A seção de motoboys salva sozinha (toggle, cadastro, links): não conta
       como alteração pendente da Loja. */
    ['input', 'change'].forEach(function (ev) {
      tab.addEventListener(ev, function (e) {
        if (e.target.closest('#accCouriers')) return;
        lojaDirty = true;
      });
    });
    var exempt = { saveStore: 1, testCepBtn: 1, mpSave: 1, mpClear: 1, changePin: 1 };
    tab.addEventListener('click', function (e) {
      if (e.target.closest('#accCouriers')) return;
      var b = e.target.closest('button');
      if (!b || exempt[b.id]) return;
      lojaDirty = true;
    });
  })();

  $('#saveStore').addEventListener('click', function () {
    var coupons = {}, couponRules = {};
    $$('#couponList .coupon-row').forEach(function (row) {
      var code = $('.code', row).value.trim().toUpperCase();
      var pct = parseFloat($('.pct', row).value);
      if (!code || !(pct > 0)) return;
      coupons[code] = Math.min(90, pct) / 100;
      couponRules[code] = {
        active: $('.ca', row).checked,
        until: $('.until', row).value || '',
        maxUses: Math.max(0, parseInt($('.max', row).value, 10) || 0),
        minOrder: Math.max(0, parseFloat($('.min', row).value) || 0)
      };
    });

    var mode = $('#stMode').value === 'km' ? 'km' : 'fixed';
    var originCep = $('#stOriginCep').value.replace(/\D/g, '');
    if (mode === 'km' && originCep.length !== 8) {
      toast('Informe o CEP da loja para cobrar por distância');
      $('#stOriginCep').focus();
      return;
    }

    var leadMin = parseInt($('#stSchedLead').value, 10);
    if (!isFinite(leadMin)) leadMin = 120;
    var slotCap = parseInt($('#stSchedCap').value, 10);
    if (!isFinite(slotCap)) slotCap = 2;

    var body = {
      name: $('#stName').value.trim(),
      tagline: $('#stTagline').value.trim(),
      fee: parseFloat($('#stFee').value) || 0,
      minOrder: parseFloat($('#stMin').value) || 0,
      whatsapp: $('#stWa').value.replace(/\D/g, ''),
      hours: $('#stHours').value.trim(),
      hoursAuto: $('#stHoursAuto').checked,
      schedule: readSchedule(),
      sched: {
        on: $('#stSchedOn').checked,
        pickup: $('#stSchedPickup').checked,
        leadMin: Math.max(0, Math.min(10080, leadMin)),
        slotCap: Math.max(0, Math.min(50, slotCap))
      },
      address: $('#stAddr').value.trim(),
      city: $('#stCity').value.trim(),
      uf: $('#stUf').value.trim().toUpperCase().slice(0, 2),
      email: $('#stEmail').value.trim(),
      originCep: originCep,
      originLat: stOriginLat,
      originLon: stOriginLon,
      delivery: {
        mode: mode,
        base: parseFloat($('#stBase').value) || 0,
        perKm: parseFloat($('#stPerKm').value) || 0,
        minFee: parseFloat($('#stMinFee').value) || 0,
        maxKm: parseFloat($('#stMaxKm').value) || 0,
        roadFactor: parseFloat($('#stRoad').value) || 1.3
      },
      banners: readBanners(),
      popup: readPopup(),
      popular: popularSel(),
      suggest: suggestSel(),
      sizes: readSizes(),
      extras: readExtras(),
      categories: readCats(),
      coupons: coupons,
      couponRules: couponRules,
      open: state.store.open !== false
    };

    var btn = $('#saveStore');
    btn.disabled = true;
    api('/api/admin/store', { method: 'PUT', body: body }).then(function (d) {
      state.store = d.store;
      lojaDirty = false;
      renderBrand();
      renderStore();
      toast('Loja atualizada');
    }).catch(function (e) { toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  $('#openToggle').addEventListener('click', function () {
    if (state.store.hoursAuto) {
      toast('Horário automático ativo — desligue na aba Loja para abrir/fechar na mão');
      return;
    }
    var open = !(state.store.open !== false);
    api('/api/admin/store', { method: 'PUT', body: { open: open } }).then(function (d) {
      state.store = d.store;
      renderBrand();
      toast(open ? 'Loja aberta — já aceita pedidos' : 'Loja fechada — app bloqueia pedidos');
    }).catch(function (e) { toast(e.message); });
  });

  $('#addCoupon').addEventListener('click', function () {
    var cps = state.store.coupons || {};
    state.store.coupons = cps;
    if (!Object.keys(cps).length) {
      state.store.coupons = { 'NOVO10': 0.10 };
    } else {
      var n = 2, code;
      do { code = 'CUPOM' + n; n++; } while (cps[code]);
      cps[code] = 0.10;
    }
    renderCoupons();
    var rows = $$('#couponList .coupon-row');
    var last = rows[rows.length - 1];
    if (last) { last.querySelector('.code').focus(); last.querySelector('.code').select(); }
  });

  $('#couponList').addEventListener('click', function (e) {
    if (!e.target.closest('[data-del]')) return;
    var row = e.target.closest('.coupon-row');
    var code = $('.code', row).value.trim().toUpperCase();
    if (state.store.coupons) delete state.store.coupons[code];
    if (state.store.couponRules) delete state.store.couponRules[code];
    renderCoupons();
  });

  // upload do logo
  $('#logoFile').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    uploadFile(file, function (path) {
      api('/api/admin/store', { method: 'PUT', body: { logo: path } })
        .then(function (d) {
          state.store = d.store;
          renderBrand();
          renderStore();
          api('/api/admin/icons', { method: 'POST' }).then(function (r) {
            toast(r.ok ? 'Logo salvo e ícones do app atualizados' : 'Logo salvo');
          }).catch(function () { toast('Logo salvo'); });
        })
        .catch(function (err) { toast(err.message); });
    }, true);
    e.target.value = '';
  });

  // ---------------------------------------------------------------- avisos

  function renderBroadcast() {
    var n = Number(state.appDevices) || 0;
    $('#bcCount').textContent = n;
    $('#bcSend').disabled = !n;

    var box = $('#bcLog');
    var log = state.broadcastLog || [];
    var clear = $('#bcClear');
    if (clear) clear.hidden = !log.length;
    if (!log.length) {
      box.innerHTML = '<div class="empty-state"><div class="ico">📣</div><b>Nenhum aviso enviado</b>' +
        '<small>Os avisos que você mandar aparecem aqui.</small></div>';
      return;
    }
    box.innerHTML = log.map(function (e) {
      var d = new Date((Number(e.at) || 0) * 1000);
      var when = isNaN(d.getTime()) ? '' :
        d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' +
        d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      return '<article class="bc-log-item">' +
        '<div class="bc-when"><span>' + esc(when) + '</span><span>' +
          (Number(e.total) || 0) + ' aparelho(s)' +
          ' <button class="btn danger ghost small bc-del" type="button" title="Apagar aviso"' +
          ' data-id="' + esc(e.id || '') + '" data-at="' + (Number(e.at) || 0) + '"' +
          ' aria-label="Apagar aviso">🗑</button></span></div>' +
        '<b>' + esc(e.title) + '</b>' +
        '<span>' + esc(e.body) + '</span>' +
        (e.url ? '<span class="bc-link">🔗 ' + esc(e.url) + '</span>' : '') +
        '</article>';
    }).join('');
  }

  function deleteBroadcast(id, at, all) {
    var msg = all ? 'Apagar todos os avisos do histórico?' : 'Apagar este aviso do histórico?';
    if (!window.confirm(msg + '\nO envio que já chegou nos clientes não é afetado.')) return;
    var body = all ? {} : { id: id || '', at: Number(at) || 0 };
    api('/api/admin/broadcast', { method: 'DELETE', body: body })
      .then(function () {
        toast(all ? 'Histórico de avisos limpo' : 'Aviso apagado');
        return loadAll();
      })
      .catch(function (e) { toast(e.message); });
  }

  var bcLogBox = $('#bcLog');
  if (bcLogBox) {
    bcLogBox.addEventListener('click', function (ev) {
      var btn = ev.target.closest('.bc-del');
      if (!btn) return;
      deleteBroadcast(btn.getAttribute('data-id'), btn.getAttribute('data-at'), false);
    });
  }
  var bcClearBtn = $('#bcClear');
  if (bcClearBtn) bcClearBtn.addEventListener('click', function () {
    deleteBroadcast('', 0, true);
  });

  function syncBcPreview() {
    var t = $('#bcTitle').value.trim();
    var b = $('#bcBody').value.trim();
    var u = $('#bcUrl').value.trim();
    $('#bcPrevTitle').textContent = t || 'Título do aviso';
    $('#bcPrevBody').textContent = b || 'A mensagem aparece aqui.';
    $('#bcPrevUrl').textContent = u;
    $('#bcPrevUrl').hidden = !u;
    $('#bcLen').textContent = $('#bcBody').value.length;
  }

  ['#bcTitle', '#bcBody', '#bcUrl'].forEach(function (sel) {
    $(sel).addEventListener('input', syncBcPreview);
  });

  $('#bcSend').addEventListener('click', function () {
    var title = $('#bcTitle').value.trim();
    var body = $('#bcBody').value.trim();
    var url = $('#bcUrl').value.trim();
    if (!title || !body) { toast('Preencha o título e a mensagem'); return; }

    var n = Number(state.appDevices) || 0;
    if (!n) { toast('Nenhum aparelho inscrito ainda'); return; }
    if (!window.confirm('Enviar "' + title + '" para ' + n + ' aparelho(s) agora?\nNão dá para cancelar o envio.')) return;

    var btn = $('#bcSend');
    btn.disabled = true;
    btn.textContent = 'Enviando…';
    api('/api/admin/broadcast', { method: 'POST', body: { title: title, body: body, url: url } })
      .then(function (d) {
        var sent = Number(d.targets) || 0;
        toast(sent ? 'Aviso enviado para ' + sent + ' aparelho(s) 📣' : 'Aviso registrado — nenhum aparelho inscrito');
        $('#bcTitle').value = '';
        $('#bcBody').value = '';
        $('#bcUrl').value = '';
        syncBcPreview();
        return loadAll();
      })
      .catch(function (e) { toast('Falha ao enviar: ' + e.message); })
      .then(function () {
        btn.textContent = 'Enviar aviso';
        btn.disabled = !n;
      });
  });

  // ---------------------------------------------------------------- upload

  function uploadFile(file, done, big) {
    if (!/^image\//.test(file.type)) { toast('Escolha um arquivo de imagem'); return; }
    var hint = $('#pmUploading');
    if (hint) hint.hidden = false;

    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = big ? 900 : 1100;
        var w = img.naturalWidth, h = img.naturalHeight;
        var scale = Math.min(1, max / Math.max(w, h));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        var dataUrl = canvas.toDataURL('image/webp', 0.86);
        var ar = canvas.height > 0 ? canvas.width / canvas.height : 0;

        api('/api/upload', { method: 'POST', body: { data: dataUrl } }).then(function (d) {
          done(d.path, ar);
        }).catch(function (e) {
          toast('Falha no envio: ' + e.message);
        }).then(function () {
          if (hint) hint.hidden = true;
        });
      };
      img.onerror = function () {
        toast('Não consegui ler essa imagem');
        if (hint) hint.hidden = true;
      };
      img.src = reader.result;
    };
    reader.onerror = function () { toast('Falha ao ler arquivo'); };
    reader.readAsDataURL(file);
  }

  // ---------------------------------------------------------------- start

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'push-orders' && !$('#app').hidden) setTab('pedidos');
    });
  }

  if (pin) {
    boot();
  } else {
    setTimeout(function () { $('#pinInput').focus(); }, 100);
  }

})();
