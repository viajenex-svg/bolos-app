/* App do motoboy — abre por link do painel (?o=<num>&t=<mtoken>) ou pelo
   link do entregador parceiro (?m=<token>): lista as entregas do dia,
   marca "a caminho"/"entregue" e compartilha a posição. */
(function () {
  'use strict';

  var PAY_TEXT = { pix: 'Pix', card: 'Cartão na entrega', cash: 'Dinheiro' };
  var ST_TEXT = ['', 'Pedido recebido', 'No forno', 'A caminho', 'Entregue'];

  /* entregador de moto (boneco em SVG) no marcador do mapa */
  var RIDER_SVG = '<svg viewBox="0 0 64 64" aria-hidden="true">' +
    '<ellipse cx="32" cy="55" rx="21" ry="4" fill="#2b2118" opacity=".18"/>' +
    '<circle cx="17" cy="46" r="8" fill="#2b2118"/><circle cx="17" cy="46" r="3" fill="#f6ece1"/>' +
    '<circle cx="47" cy="46" r="8" fill="#2b2118"/><circle cx="47" cy="46" r="3" fill="#f6ece1"/>' +
    '<path d="M13 40c0-5 4-8 9-8h9l4 8z" fill="#f4761d"/>' +
    '<rect x="30" y="36" width="13" height="5" rx="2.5" fill="#3a2e24"/>' +
    '<path d="M40 41l6-16" stroke="#f4761d" stroke-width="7" stroke-linecap="round"/>' +
    '<path d="M44 25h6" stroke="#2b2118" stroke-width="3.5" stroke-linecap="round"/>' +
    '<rect x="15" y="29" width="15" height="6" rx="3" fill="#2b2118"/>' +
    '<rect x="12" y="15" width="14" height="15" rx="3" fill="#e2574c"/>' +
    '<rect x="12" y="15" width="14" height="5" rx="2.5" fill="#f4761d"/>' +
    '<path d="M30 30l4 6 5 3" stroke="#3c5a78" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M30 31l5-14" stroke="#f4761d" stroke-width="9" stroke-linecap="round"/>' +
    '<path d="M35 18l9 8" stroke="#f4761d" stroke-width="6" stroke-linecap="round"/>' +
    '<circle cx="45" cy="26" r="2.6" fill="#8d5a3b"/>' +
    '<circle cx="36" cy="12" r="6.5" fill="#2b2118"/>' +
    '<path d="M35 8.5h4a3.5 3.5 0 0 1 0 7h-4z" fill="#cfe6f2"/>' +
    '</svg>';
  /* pinos da loja e da casa no mapa */
  var STORE_SVG = '<svg viewBox="0 0 40 48" aria-hidden="true">' +
    '<ellipse cx="20" cy="45" rx="13" ry="2.5" fill="#2b2118" opacity=".18"/>' +
    '<rect x="8" y="22" width="24" height="21" rx="2" fill="#fdf6ec" stroke="#2b2118" stroke-width="1.6"/>' +
    '<path d="M5 22h30l-2.5-8h-25z" fill="#e2574c" stroke="#2b2118" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M11 14l-1.2 8M18.5 14l-.6 8M26 14l.6 8M33 14l1 8" stroke="#fdf6ec" stroke-width="2.4"/>' +
    '<rect x="15.5" y="31" width="9" height="12" rx="1.5" fill="#2b2118"/>' +
    '<rect x="10" y="26" width="5.5" height="4.5" rx="1" fill="#cfe6f2" stroke="#2b2118" stroke-width="1"/>' +
    '<rect x="24.5" y="26" width="5.5" height="4.5" rx="1" fill="#cfe6f2" stroke="#2b2118" stroke-width="1"/>' +
    '</svg>';
  var HOME_SVG = '<svg viewBox="0 0 40 48" aria-hidden="true">' +
    '<ellipse cx="20" cy="45" rx="13" ry="2.5" fill="#2b2118" opacity=".18"/>' +
    '<rect x="27" y="8" width="4" height="7" rx="1" fill="#2b2118"/>' +
    '<path d="M4 23L20 9l16 14" fill="#e2574c" stroke="#2b2118" stroke-width="2.6" stroke-linejoin="round"/>' +
    '<rect x="9" y="22" width="22" height="21" rx="1.5" fill="#fdf6ec" stroke="#2b2118" stroke-width="1.6"/>' +
    '<rect x="16.5" y="31" width="8" height="12" rx="1" fill="#8d5a3b" stroke="#2b2118" stroke-width="1.2"/>' +
    '<rect x="11.5" y="26" width="4.5" height="4.5" rx="1" fill="#cfe6f2" stroke="#2b2118" stroke-width="1"/>' +
    '<rect x="24" y="26" width="4.5" height="4.5" rx="1" fill="#cfe6f2" stroke="#2b2118" stroke-width="1"/>' +
    '</svg>';
  var SEND_MS = 3000;    /* no máximo um envio a cada 3 s... */
  var SEND_M = 15;       /* ...ou quando andar mais de 15 m. */
  var POLL_MS = 30000;

  var $ = function (id) { return document.getElementById(id); };

  function qparam(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
  }

  var num = qparam('o') || '';
  var tok = qparam('t') || '';
  var ctoken = qparam('m') || '';   /* entregador parceiro (link permanente) */

  /* autenticação: link do pedido (o + t) ou entregador (m) */
  function authBody(extra) {
    var b = { num: num };
    if (tok) b.t = tok;
    if (ctoken) b.m = ctoken;
    if (extra) for (var k in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, k)) b[k] = extra[k];
    }
    return b;
  }

  function orderQuery(extra) {
    var q = 'num=' + encodeURIComponent(num);
    if (tok) q += '&t=' + encodeURIComponent(tok);
    if (ctoken) q += '&m=' + encodeURIComponent(ctoken);
    return q + (extra || '');
  }

  var S = {
    order: null,
    status: 0,
    busy: false,
    codeRequired: false,   /* servidor exige o código de 4 dígitos para entregar */
    arrivedAt: 0,
    watchId: null,
    lastSentAt: 0,
    lastSent: null,
    lastFix: null,
    pollTimer: null,
    chat: [],
    lastChatAt: 0,
    chatTimer: null,
    wake: null,
    map: null,
    layers: {},
    routeCoords: null,
    fitted: false,
    pushOn: false
  };

  /* ---------------- utilidades ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function brl(v) {
    return 'R$ ' + (Number(v) || 0).toFixed(2).replace('.', ',');
  }

  function onlyDigits(s) { return String(s || '').replace(/\D/g, ''); }

  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 4000);
  }

  function apiGet(path) {
    return fetch(path, { cache: 'no-store' }).then(function (r) {
      return r.json().then(function (d) { return { code: r.status, data: d }; },
                          function () { return { code: r.status, data: {} }; });
    });
  }

  function apiPost(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().then(function (d) { return { code: r.status, data: d }; },
                          function () { return { code: r.status, data: {} }; });
    });
  }

  function distanceM(a, b) {
    var R = 6371000;
    var dLat = (b.lat - a.lat) * Math.PI / 180;
    var dLon = (b.lon - a.lon) * Math.PI / 180;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /* ---------------- telas ---------------- */

  function errorCard(title, msg) {
    $('loading').hidden = true;
    $('main').hidden = true;
    $('bar').hidden = true;
    $('doneCard').hidden = true;
    $('errTitle').textContent = title;
    $('errMsg').textContent = msg;
    $('errorCard').hidden = false;
  }

  function renderOrder(o) {
    var nm = o.store || '';
    if (nm) $('brandName').textContent = nm;
    $('cName').textContent = o.name || 'Cliente';
    $('cAddr').textContent = o.addr || 'Endereço não informado';
    $('cPay').textContent = (PAY_TEXT[o.pay] || o.pay || '—') +
      (o.pay === 'cash' && Number(o.cashReceived) > 0 ? ' · leva troco para ' + brl(o.cashReceived) : '');
    $('cTotal').textContent = brl(o.total);

    var tel = onlyDigits(o.phone);
    var call = $('callBtn');
    if (tel) { call.href = 'tel:' + tel; call.hidden = false; }
    else call.hidden = true;

    var items = o.items || [];
    var box = $('itemsCard');
    if (items.length) {
      var html = '<div class="lbl">Itens do pedido</div>';
      for (var i = 0; i < items.length; i++) {
        html += '<div class="row"><span>' + esc(items[i].name) + '</span>' +
                '<b>' + (Number(items[i].qty) || 1) + '×</b></div>';
      }
      box.innerHTML = html;
      box.hidden = false;
    } else {
      box.hidden = true;
    }
  }

  function renderNav(d) {
    var o = (d && d.order) || S.order || {};
    var dest = (d && d.dest) || null;
    var coords = d && d.route && d.route.coords;
    if (!dest && coords && coords.length > 1) {
      var last = coords[coords.length - 1];
      dest = { lat: last[0], lon: last[1] };
    }
    var addr = o.addr || '';
    var row = $('navRow');
    if (!dest && !addr) { row.hidden = true; return; }
    row.hidden = false;
    if (dest) {
      var ll = Number(dest.lat).toFixed(6) + ',' + Number(dest.lon).toFixed(6);
      $('wazeBtn').href = 'https://waze.com/ul?ll=' + ll + '&navigate=yes';
      $('mapsBtn').href = 'https://www.google.com/maps/dir/?api=1&destination=' +
        ll + '&travelmode=driving';
    } else {
      var q = encodeURIComponent(addr);
      $('wazeBtn').href = 'https://waze.com/ul?q=' + q + '&navigate=yes';
      $('mapsBtn').href = 'https://www.google.com/maps/dir/?api=1&destination=' +
        q + '&travelmode=driving';
    }
  }

  function renderStatus(st) {
    var pill = $('statusPill');
    pill.className = 'pill' + (st === 3 ? ' s3' : st === 4 ? ' s4' : '');
    pill.textContent = ST_TEXT[st] || '—';

    var b = $('actionBtn');
    b.className = 'btn ' + (st === 3 ? 'finish' : 'go');
    b.textContent = st === 3 ? 'Entregue ✓' : st >= 4 ? 'Entregue' : 'Iniciar entrega';
    b.disabled = S.busy || st >= 4;

    var ab = $('arrivedBtn');
    ab.hidden = st !== 3;
    if (st === 3) {
      ab.className = 'btn arrived' + (S.arrivedAt ? ' done' : '');
      ab.textContent = S.arrivedAt ? 'Cliente avisado ✓' : 'Cheguei';
      ab.disabled = S.busy || !!S.arrivedAt;
    }

    var dot = $('liveDot');
    dot.className = 'dot' + (st === 3 ? ' on' : '');
  }

  /* ---------------- conversa com o cliente ---------------- */

  function updateChatUI() {
    var show = S.status === 3 && !!S.order && !!onlyDigits(S.order.phone);
    $('chatCard').hidden = !show;
    if (show) startChatPoll();
  }

  function renderChat() {
    var box = $('chatList');
    box.textContent = '';
    if (!S.chat.length) {
      var e = document.createElement('div');
      e.className = 'chat-empty';
      e.textContent = 'Nenhuma mensagem ainda. Escreva abaixo — o cliente recebe pelo WhatsApp.';
      box.appendChild(e);
      return;
    }
    for (var i = 0; i < S.chat.length; i++) {
      var c = S.chat[i];
      var b = document.createElement('div');
      b.className = 'bubble ' + (c.from === 'mb' ? 'mb' : 'cl');
      var t = document.createElement('span');
      t.textContent = c.text;                 /* texto do WhatsApp nunca vira HTML */
      b.appendChild(t);
      if (c.from === 'mb' && c.sent === false) {
        var f = document.createElement('span');
        f.className = 'fail';
        f.textContent = 'não saiu — confira o WhatsApp da loja';
        b.appendChild(f);
      }
      box.appendChild(b);
    }
    box.scrollTop = box.scrollHeight;
  }

  function mergeChat(list) {
    var seen = {};
    var i, added = false;
    for (i = 0; i < S.chat.length; i++) seen[S.chat[i].mid] = true;
    list = list || [];
    for (i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || !c.mid || seen[c.mid]) continue;
      seen[c.mid] = true;
      S.chat.push({
        from: c.from === 'mb' ? 'mb' : 'cl',
        text: String(c.text || ''),
        at: Number(c.at) || 0,
        mid: String(c.mid),
        sent: true
      });
      added = true;
    }
    if (S.chat.length > 150) S.chat = S.chat.slice(-150);
    for (i = 0; i < S.chat.length; i++) {
      if (S.chat[i].at > S.lastChatAt) S.lastChatAt = S.chat[i].at;
    }
    if (added) {
      S.chat.sort(function (a, b) { return a.at - b.at; });
      renderChat();
    }
  }

  function chatTick() {
    if (!num || (!tok && !ctoken)) return;
    apiGet('/api/motoboy/chat?' + orderQuery('&since=' + (S.lastChatAt || 0)))
      .then(function (r) {
        if (!r.data || !r.data.ok) return;
        if (Number(r.data.status) >= 4) { finishUI(); return; }
        if (r.data.arrivedAt && !S.arrivedAt) {
          S.arrivedAt = Number(r.data.arrivedAt) || 0;
          renderStatus(S.status);
        }
        mergeChat(r.data.chat);
      })
      .catch(function () {});
  }

  function startChatPoll() {
    if (S.chatTimer) return;
    S.chatTimer = setInterval(function () {
      if (document.hidden || S.status !== 3) return;
      chatTick();
    }, 5000);
  }

  function stopChatPoll() {
    if (S.chatTimer) { clearInterval(S.chatTimer); S.chatTimer = null; }
  }

  function sendChat(ev) {
    if (ev) ev.preventDefault();
    if (S.status !== 3) return;
    var inp = $('chatInput');
    var text = String(inp.value || '').trim();
    if (!text) return;
    inp.value = '';
    var localMid = 'local-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    var item = { from: 'mb', text: text.slice(0, 500), at: Date.now(),
                 mid: localMid, sent: true, pending: true };
    S.chat.push(item);
    renderChat();
    var btn = $('chatSend');
    btn.disabled = true;
    apiPost('/api/motoboy/chat', authBody({ text: text }))
      .then(function (r) {
        btn.disabled = false;
        item.pending = false;
        if (r.data && r.data.ok) {
          /* o poll pode ter trazido a versão gravada antes da resposta */
          for (var i = 0; i < S.chat.length; i++) {
            if (S.chat[i] !== item && S.chat[i].mid === r.data.mid) {
              S.chat.splice(i, 1); i--;
            }
          }
          item.mid = String(r.data.mid);
          item.at = Number(r.data.at) || item.at;
          item.sent = r.data.sent !== false;
          if (item.at > S.lastChatAt) S.lastChatAt = item.at;
          if (r.data.sent === false) toast('Mensagem gravada, mas não saiu no WhatsApp agora.');
        } else {
          item.sent = false;
          renderChat();
          if (r.code === 409) { toast('A entrega não está em andamento.'); refresh(); return; }
          toast('Não consegui enviar. Confira a conexão.');
        }
        S.chat.sort(function (a, b) { return a.at - b.at; });
        renderChat();
      })
      .catch(function () {
        btn.disabled = false;
        item.pending = false;
        item.sent = false;
        renderChat();
        toast('Sem conexão. Tente de novo.');
      });
  }

  function arrived() {
    if (S.status !== 3 || S.busy || S.arrivedAt) return;
    S.busy = true;
    renderStatus(S.status);
    apiPost('/api/motoboy/arrived', authBody())
      .then(function (r) {
        S.busy = false;
        if (r.data && r.data.ok) {
          S.arrivedAt = Number(r.data.arrivedAt) || Math.floor(Date.now() / 1000);
          renderStatus(S.status);
          toast(r.data.already ? 'O cliente já tinha sido avisado.'
                               : 'Cliente avisado: o bolo chegou! 🎉');
          return;
        }
        renderStatus(S.status);
        if (r.code === 409) { toast('A entrega não está em andamento.'); refresh(); }
        else toast('Não consegui avisar. Confira a conexão.');
      })
      .catch(function () {
        S.busy = false;
        renderStatus(S.status);
        toast('Sem conexão. Tente de novo.');
      });
  }

  var doneTimer = null;

  function finishUI() {
    S.status = 4;
    stopAll();
    renderStatus(4);
    $('chatCard').hidden = true;
    $('main').hidden = true;
    $('bar').hidden = true;
    $('loading').hidden = true;
    $('errorCard').hidden = true;
    $('doneCard').hidden = false;

    /* Quem abriu o pedido pela lista ("Minhas entregas") entregou e quer
       ver as próximas: mostra o botão e volta sozinho em 6 s. */
    var back = $('doneBack');
    var msg = $('doneMsg');
    if (doneTimer) { clearTimeout(doneTimer); doneTimer = null; }
    if (ctoken) {
      var url = '/motoboy/?m=' + encodeURIComponent(ctoken);
      back.href = url;
      back.hidden = false;
      msg.textContent = 'O cliente já viu o pedido como entregue. ' +
        'Voltando para as suas entregas…';
      doneTimer = setTimeout(function () {
        doneTimer = null;
        location.href = url;
      }, 6000);
    } else {
      back.hidden = true;
      msg.textContent = 'O cliente já viu o pedido como entregue. Pode fechar esta página.';
    }
  }

  /* ---------------- carregar ---------------- */

  function boot() {
    if (ctoken && !num) { dayMode(); return; }
    if (!num || (!tok && !ctoken)) {
      errorCard('Abra o link enviado pelo painel',
        'Este endereço não tem o pedido. Use o link do pedido ou o link do entregador gerado no painel da loja.');
      return;
    }
    load();
  }

  function load() {
    $('loading').hidden = false;
    apiGet('/api/motoboy/order?' + orderQuery())
      .then(function (r) {
        $('loading').hidden = true;
        if (r.code === 404) {
          return errorCard('Link inválido ou expirado',
            'Peça um link novo no painel da loja. Cada link vale só para o pedido dele.');
        }
        if (r.code === 429) {
          return errorCard('Muitas tentativas', 'Aguarde um minuto e recarregue a página.');
        }
        if (!r.data || !r.data.ok) {
          return errorCard('Não foi possível abrir a entrega',
            'Confira a conexão com a loja e recarregue a página.');
        }
        apply(r.data);
      })
      .catch(function () {
        $('loading').hidden = true;
        errorCard('Sem conexão', 'Não consegui falar com a loja. Confira o Wi-Fi ou o 4G e recarregue.');
      });
  }

  function apply(d) {
    var o = d.order || {};
    var st = Number(d.status) || Number(o.status) || 1;
    S.order = o;
    S.arrivedAt = Number(o.arrivedAt) || 0;
    S.codeRequired = !!o.codeRequired;

    $('errorCard').hidden = true;
    $('orderNum').hidden = false;
    $('orderNum').textContent = '#' + o.num;
    if (ctoken) {
      var back = $('backDay');
      back.href = '/motoboy/?m=' + encodeURIComponent(ctoken);
      back.hidden = false;
    }
    renderOrder(o);
    renderNav(d);
    renderStatus(st);

    if (st >= 4) { finishUI(); return; }

    S.status = st;
    $('main').hidden = false;
    $('bar').hidden = false;
    renderMap(d);
    updateChatUI();
    if (st === 3) {
      startGps();
      startPoll();
      chatTick();
    }
  }

  /* ---------------- mapa ---------------- */

  function ensureMap() {
    if (S.map) return S.map;
    if (typeof L === 'undefined') return null;
    var box = $('map');
    if (!box) return null;
    S.map = L.map(box, { zoomControl: false });
    S.map.setView([-8.05, -34.88], 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(S.map);
    return S.map;
  }

  function paintProgress(idx) {
    var c = S.routeCoords;
    if (!c || !S.layers.left) return;
    idx = Math.max(0, Math.min(Number(idx) || 0, c.length - 1));
    S.layers.done.setLatLngs(c.slice(0, idx + 1));
    S.layers.left.setLatLngs(c.slice(idx));
  }

  function renderMap(d) {
    if (!d) return;
    if (d.dest || d.origin) $('mapCard').hidden = false;
    var m = ensureMap();
    if (!m) { $('mapLine').textContent = 'Mapa indisponível neste aparelho — siga o endereço acima.'; return; }
    setTimeout(function () { if (S.map) S.map.invalidateSize(); }, 80);

    if (d.origin && !S.layers.origin) {
      S.layers.origin = L.marker([d.origin.lat, d.origin.lon], {
        icon: L.divIcon({ className: 'tl-pin', html: STORE_SVG,
                          iconSize: [40, 48], iconAnchor: [20, 46] })
      }).addTo(m).bindPopup('Loja');
    } else if (d.origin && S.layers.origin) {
      S.layers.origin.setLatLng([d.origin.lat, d.origin.lon]);
    }
    if (d.dest && !S.layers.dest) {
      S.layers.dest = L.marker([d.dest.lat, d.dest.lon], {
        icon: L.divIcon({ className: 'tl-pin', html: HOME_SVG,
                          iconSize: [40, 48], iconAnchor: [20, 46] })
      }).addTo(m).bindPopup('Entregar aqui');
    } else if (d.dest && S.layers.dest) {
      S.layers.dest.setLatLng([d.dest.lat, d.dest.lon]);
    }

    var coords = d.route && d.route.coords && d.route.coords.length > 1 ? d.route.coords : null;
    var near = d.origin && d.dest &&
      Math.abs(d.origin.lat - d.dest.lat) < 0.0006 && Math.abs(d.origin.lon - d.dest.lon) < 0.0006;
    if (coords && (near || (Number(d.route.distanceM) > 0 && Number(d.route.distanceM) < 60))) {
      coords = null;
    }
    if (coords) {
      if (S.layers.fallback) { m.removeLayer(S.layers.fallback); S.layers.fallback = null; }
      if (!S.layers.left) {
        S.layers.left = L.polyline([], { color: '#f4761d', weight: 5, opacity: 0.95 }).addTo(m);
        S.layers.done = L.polyline([], { color: '#9a8f86', weight: 5, opacity: 0.95 }).addTo(m);
      }
      S.routeCoords = coords;
      paintProgress(d.route.idx);
      var km = (Number(d.route.distanceM) || 0) / 1000;
      var min = Math.round((Number(d.route.durationS) || 0) / 60);
      $('mapLine').textContent = 'Rota: ' + km.toFixed(1).replace('.', ',') + ' km · ~' +
        Math.max(1, min) + ' min — cinza já feito, laranja o que falta';
    } else if (d.origin && d.dest && !near) {
      if (S.layers.left) { m.removeLayer(S.layers.left); S.layers.left = null; }
      if (S.layers.done) { m.removeLayer(S.layers.done); S.layers.done = null; }
      if (!S.layers.fallback) {
        S.layers.fallback = L.polyline(
          [[d.origin.lat, d.origin.lon], [d.dest.lat, d.dest.lon]],
          { color: '#f4761d', weight: 4, dashArray: '8 8', opacity: 0.8 }
        ).addTo(m);
      }
      $('mapLine').textContent = 'Sem rota traçada — linha reta da loja até o cliente.';
    } else if (near) {
      if (S.layers.left) { m.removeLayer(S.layers.left); S.layers.left = null; }
      if (S.layers.done) { m.removeLayer(S.layers.done); S.layers.done = null; }
      if (S.layers.fallback) { m.removeLayer(S.layers.fallback); S.layers.fallback = null; }
      $('mapLine').textContent = 'Loja e endereço no mesmo ponto — siga o endereço acima.';
    } else {
      $('mapLine').textContent = 'Calculando a rota…';
    }

    if (!S.fitted) {
      var pts = [];
      if (coords) pts = coords.slice();
      else {
        if (d.origin) pts.push([d.origin.lat, d.origin.lon]);
        if (d.dest) pts.push([d.dest.lat, d.dest.lon]);
      }
      var me = (d.courier && d.courier.lat != null) ? [d.courier.lat, d.courier.lon] : null;
      if (!me && S.lastFix && S.lastFix.lat != null) me = [S.lastFix.lat, S.lastFix.lon];
      if (me) pts.push(me);
      if (pts.length) {
        var b = L.latLngBounds(pts);
        var sw = b.getSouthWest(), ne = b.getNorthEast();
        if (Math.abs(ne.lat - sw.lat) < 0.0006 && Math.abs(ne.lng - sw.lng) < 0.0006) {
          m.setView(b.getCenter(), 16, { animate: false });
        } else {
          m.fitBounds(b.pad(0.2), { animate: false, maxZoom: 16 });
        }
        S.fitted = true;
      }
    }
  }

  function moveMe(f) {
    var m = ensureMap();
    if (!m) return;
    var ll = [f.lat, f.lon];
    if (!S.layers.me) {
      S.layers.me = L.marker(ll, {
        icon: L.divIcon({ className: 'tl-scooter', html: '<span>' + RIDER_SVG + '</span>',
                          iconSize: [44, 44], iconAnchor: [22, 22] }),
        zIndexOffset: 600
      }).addTo(m);
    } else {
      S.layers.me.setLatLng(ll);
    }
  }

  /* ---------------- GPS ---------------- */

  function gpsUI(kind, title, sub, retry) {
    $('gpsBox').hidden = false;
    $('gpsDot').className = 'gps-dot ' + kind;
    $('gpsTitle').textContent = title;
    $('gpsSub').textContent = sub;
    $('gpsRetry').hidden = !retry;
  }

  function startGps() {
    $('gpsBox').hidden = false;
    if (S.watchId != null) return;
    if (!navigator.geolocation) {
      gpsUI('err', 'Sem GPS neste aparelho', 'Marque "Entregue" normalmente ao chegar.', false);
      return;
    }
    if (!window.isSecureContext) {
      gpsUI('warn', 'GPS bloqueado neste endereço',
        'O navegador só libera localização em HTTPS ou no próprio celular da loja (localhost). ' +
        'A entrega continua funcionando: use o mapa/endereço e marque entregue ao chegar.', false);
      return;
    }
    gpsUI('warn', 'Ligando o GPS…', 'Aceite a permissão de localização.', false);
    S.watchId = navigator.geolocation.watchPosition(onFix, onGpsError, {
      enableHighAccuracy: true, maximumAge: 5000, timeout: 30000
    });
    acquireWake();
  }

  function stopWatch() {
    if (S.watchId != null) {
      try { navigator.geolocation.clearWatch(S.watchId); } catch (e) {}
      S.watchId = null;
    }
  }

  function retryGps() {
    stopWatch();
    startGps();
  }

  function onGpsError(e) {
    if (e && e.code === 1) {
      stopWatch();
      gpsUI('err', 'Permissão de localização negada',
        'Libere a localização para este site nas configurações do navegador e toque em Tentar.', true);
    } else if (e && e.code === 2) {
      gpsUI('warn', 'Sem sinal de GPS', 'Vá para um lugar aberto e toque em Tentar.', true);
    } else {
      gpsUI('warn', 'GPS demorando', 'Ainda procurando sinal. Toque em Tentar se demorar.', true);
    }
  }

  function onFix(p) {
    var c = p.coords;
    var f = {
      lat: c.latitude,
      lon: c.longitude,
      acc: c.accuracy,
      heading: (typeof c.heading === 'number' && isFinite(c.heading)) ? c.heading : null,
      speed: (typeof c.speed === 'number' && isFinite(c.speed)) ? c.speed * 3.6 : null
    };
    S.lastFix = f;
    moveMe(f);

    var now = Date.now();
    var moved = S.lastSent ? distanceM(S.lastSent, f) : Infinity;
    if (now - S.lastSentAt < SEND_MS && moved < SEND_M) {
      gpsUI('ok', 'GPS ativo', 'Precisão de ' + Math.round(f.acc || 0) + ' m — enviando a cada ~10 s', false);
      return;
    }
    sendFix(f);
  }

  function sendFix(f) {
    S.lastSentAt = Date.now();
    S.lastSent = { lat: f.lat, lon: f.lon };
    apiPost('/api/motoboy/location', authBody({
      lat: f.lat, lon: f.lon,
      acc: f.acc, heading: f.heading, speed: f.speed
    })).then(function (r) {
      if (r.code === 409) { finishUI(); return; }
      if (r.data && r.data.ok) {
        gpsUI('ok', 'GPS ativo', 'Posição enviada · precisão ' + Math.round(f.acc || 0) + ' m', false);
        if (r.data.idx != null) paintProgress(r.data.idx);
      } else {
        gpsUI('warn', 'GPS ativo', 'Posição não enviada — tento de novo em instantes', false);
      }
    }).catch(function () {
      gpsUI('warn', 'GPS ativo', 'Sem conexão — a posição vai na próxima tentativa', false);
    });
  }

  /* ---------------- tela acesa / envio final ---------------- */

  function acquireWake() {
    if (!navigator.wakeLock || S.wake) return;
    navigator.wakeLock.request('screen').then(function (w) {
      S.wake = w;
      w.addEventListener('release', function () { S.wake = null; });
    }).catch(function () {});
  }

  function releaseWake() {
    if (S.wake) {
      try { S.wake.release(); } catch (e) {}
      S.wake = null;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    if (ctoken && !num) { dayTick(false); return; }
    if (S.status !== 3) return;
    acquireWake();
    if (S.watchId == null) startGps();
    chatTick();          /* mensagens que chegaram com a tela apagada */
  });

  window.addEventListener('pagehide', function () {
    if (S.status !== 3 || !S.lastFix) return;
    try {
      var body = new Blob([JSON.stringify(authBody({
        lat: S.lastFix.lat, lon: S.lastFix.lon,
        acc: S.lastFix.acc, heading: S.lastFix.heading, speed: S.lastFix.speed
      }))], { type: 'application/json' });
      navigator.sendBeacon('/api/motoboy/location', body);
    } catch (e) {}
  });

  /* ---------------- ações ---------------- */

  function startDelivery() {
    if (S.busy || S.status >= 4) return;
    S.busy = true;
    renderStatus(S.status);
    apiPost('/api/motoboy/status', authBody({ status: 3 }))
      .then(function (r) {
        S.busy = false;
        if (r.data && r.data.ok) {
          S.status = 3;
          renderStatus(3);
          $('main').hidden = false;
          $('bar').hidden = false;
          startGps();
          startPoll();
          updateChatUI();
          chatTick();
          refresh();
          return;
        }
        renderStatus(S.status);
        if (r.code === 409) { toast('Este pedido já está em outra etapa.'); load(); }
        else toast('Não consegui iniciar. Confira a conexão.');
      })
      .catch(function () {
        S.busy = false;
        renderStatus(S.status);
        toast('Sem conexão. Tente de novo.');
      });
  }

  function deliver() {
    if (S.busy) return;
    if (S.codeRequired) { openCodeModal(); return; }
    if (!window.confirm('Confirmar que a entrega foi concluída?')) return;
    sendDeliver('');
  }

  /* --------- popup do código de entrega --------- */

  function openCodeModal() {
    var inp = $('codeInput');
    inp.value = '';
    $('codeErr').hidden = true;
    $('codeSubmit').disabled = false;
    var tel = onlyDigits(S.order && S.order.phone);
    if (tel) { $('codeCall').href = 'tel:' + tel; $('codeCall').hidden = false; }
    else $('codeCall').hidden = true;
    $('codeModal').hidden = false;
    setTimeout(function () { try { inp.focus(); } catch (e) {} }, 80);
  }

  function closeCodeModal() { $('codeModal').hidden = true; }

  function showCodeErr(msg) {
    var e = $('codeErr');
    e.textContent = msg;
    e.hidden = false;
    var inp = $('codeInput');
    inp.value = '';
    try { inp.focus(); } catch (err) {}
  }

  function submitCode() {
    if (S.busy) return;
    var code = onlyDigits($('codeInput').value);
    if (code.length !== 4) { showCodeErr('Digite os 4 números do código.'); return; }
    sendDeliver(code);
  }

  function sendDeliver(code) {
    if (S.busy) return;
    S.busy = true;
    renderStatus(S.status);
    $('codeSubmit').disabled = true;
    apiPost('/api/motoboy/status', authBody({ status: 4, code: code }))
      .then(function (r) {
        S.busy = false;
        $('codeSubmit').disabled = false;
        if (r.data && r.data.ok) { closeCodeModal(); finishUI(); return; }
        renderStatus(S.status);
        if (r.code === 400) {
          if ($('codeModal').hidden) openCodeModal();
          showCodeErr((r.data && r.data.error) || 'Código incorreto. Confira com o cliente.');
          return;
        }
        if (r.code === 429) {
          if ($('codeModal').hidden) openCodeModal();
          showCodeErr('Muitas tentativas. Espere um minuto e tente de novo.');
          return;
        }
        if (r.code === 409) { closeCodeModal(); load(); return; }
        toast('Não consegui marcar. Confira a conexão.');
      })
      .catch(function () {
        S.busy = false;
        $('codeSubmit').disabled = false;
        renderStatus(S.status);
        toast('Sem conexão. Tente de novo.');
      });
  }

  /* ---------------- reconciliação ---------------- */

  function startPoll() {
    if (S.pollTimer) return;
    S.pollTimer = setInterval(refresh, POLL_MS);
  }

  function refresh() {
    if (!num || (!tok && !ctoken)) return;
    apiGet('/api/motoboy/order?' + orderQuery())
      .then(function (r) {
        if (!r.data || !r.data.ok) return;
        var st = Number(r.data.status) || 0;
        if (r.data.order) {
          S.order = r.data.order;
          S.arrivedAt = Number(r.data.order.arrivedAt) || 0;
          S.codeRequired = !!r.data.order.codeRequired;
        }
        if (st >= 4 && S.status !== 4) { finishUI(); return; }
        renderNav(r.data);
        renderMap(r.data);
        renderStatus(st || S.status);
      })
      .catch(function () {});
  }

  function stopAll() {
    stopWatch();
    stopChatPoll();
    if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; }
    releaseWake();
    $('gpsBox').hidden = true;
  }

  /* ---------------- entregador parceiro: lista do dia ---------------- */

  var DAY_POLL_MS = 20000;
  var dayTimer = null;
  var dayOrders = [];

  function inApp() {
    return !!(window.BolosApp && typeof window.BolosApp.setOnline === 'function');
  }

  function appOnline() {
    try { return String(window.BolosApp.isOnline()) === '1'; } catch (e) { return false; }
  }

  function dayMode() {
    document.title = 'Minhas entregas';
    $('loading').hidden = true;
    $('main').hidden = true;
    $('bar').hidden = true;
    $('doneCard').hidden = true;
    $('statusPill').hidden = true;
    $('liveDot').className = 'dot';
    if (inApp()) {
      $('dayInstall').hidden = true;
      $('dayConfig').hidden = false;
      $('dayNote').textContent = 'Com o app, o GPS e os avisos continuam mesmo com a tela apagada.';
    }
    $('dayView').hidden = false;
    updateOnlineUI();
    dayTick(true);
    dayTimer = setInterval(function () {
      if (!document.hidden) dayTick();
    }, DAY_POLL_MS);
    if (!inApp()) {
      registerWebPush(false).then(updateOnlineUI);
    }
  }

  function dayTick(first) {
    apiGet('/api/courier/orders?m=' + encodeURIComponent(ctoken))
      .then(function (r) {
        if (r.code === 404) {
          if (dayTimer) { clearInterval(dayTimer); dayTimer = null; }
          return errorCard('Link do entregador inválido',
            'Peça um link novo para o dono da loja. Pode ser que o cadastro tenha sido desligado.');
        }
        if (!r.data || !r.data.ok) {
          if (first) toast('Não consegui falar com a loja. Tento de novo em instantes.');
          return;
        }
        var d = r.data;
        if (d.store) $('brandName').textContent = d.store;
        if (d.courier && d.courier.name) {
          $('dayName').textContent = 'Olá, ' + d.courier.name;
        }
        dayOrders = d.orders || [];
        renderDay();
      })
      .catch(function () {
        if (first) toast('Sem conexão. Confira o Wi-Fi ou o 4G.');
      });
  }

  function renderDay() {
    var box = $('dayList');
    box.textContent = '';
    if (!dayOrders.length) {
      var e = document.createElement('div');
      e.className = 'day-empty';
      e.textContent = 'Nenhuma entrega para você agora. Quando a loja chamar, ' +
        'o pedido aparece aqui e o celular avisa.';
      box.appendChild(e);
      $('daySub').textContent = 'Tudo em dia. Pode fechar esta tela.';
      return;
    }
    var live = dayOrders.filter(function (o) { return Number(o.status) < 4; }).length;
    $('daySub').textContent = live
      ? (live === 1 ? '1 entrega em aberto. Toque para abrir.' :
         live + ' entregas em aberto. Toque para abrir.')
      : 'Entregas concluídas hoje.';
    for (var i = 0; i < dayOrders.length; i++) {
      var o = dayOrders[i];
      var st = Number(o.status) || 1;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'day-item' + (st >= 4 ? ' done' : '');
      b.setAttribute('data-open', String(o.num));

      var top = document.createElement('div');
      top.className = 'day-top';
      var n = document.createElement('b');
      n.textContent = '#' + o.num;
      var pill = document.createElement('span');
      pill.className = 'day-pill s' + st;
      pill.textContent = ST_TEXT[st] || '';
      top.appendChild(n);
      top.appendChild(pill);

      var nm = document.createElement('div');
      nm.className = 'day-name';
      nm.textContent = (o.name || 'Cliente') + ' · ' + brl(o.total);

      var ad = document.createElement('div');
      ad.className = 'day-addr';
      ad.textContent = o.addr || '';

      b.appendChild(top);
      b.appendChild(nm);
      b.appendChild(ad);
      box.appendChild(b);
    }
  }

  function openDayOrder(n) {
    location.href = '/motoboy/?o=' + encodeURIComponent(n) +
      '&m=' + encodeURIComponent(ctoken);
  }

  function updateOnlineUI() {
    var on = inApp() ? appOnline() : S.pushOn;
    var btn = $('onlineBtn');
    btn.className = 'online' + (on ? ' on' : '');
    btn.textContent = on ? (inApp() ? 'Online ✓' : 'Avisos ligados ✓')
      : (inApp() ? 'Ficar online' : 'Ligar avisos');
    $('liveDot').className = 'dot' + (on ? ' on' : '');
  }

  /* Web Push no navegador (dentro do APK quem avisa é o serviço nativo) */
  function b64ToBytes(s) {
    var pad = '='.repeat((4 - s.length % 4) % 4);
    var raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  function registerWebPush(ask) {
    if (!pushSupported()) {
      if (ask) toast('Este navegador não aceita avisos — instale o app Android.');
      return Promise.resolve(false);
    }
    var askNow = ask || Notification.permission === 'granted';
    var perm = askNow ? Promise.resolve(Notification.requestPermission())
      : Promise.resolve(Notification.permission);
    return perm.then(function (p) {
      if (p !== 'granted') {
        if (ask) toast('Avisos bloqueados. Libere as notificações deste site no navegador.');
        return false;
      }
      return navigator.serviceWorker.register('/motoboy/sw.js', { scope: '/motoboy/' })
        .then(function (reg) {
          return fetch('/api/push/key', { cache: 'no-store' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!j || !j.key) throw new Error('sem chave');
              var want = b64ToBytes(j.key);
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
        })
        .then(function (sub) {
          var j = sub.toJSON ? sub.toJSON() : sub;
          return fetch('/api/courier/push?m=' + encodeURIComponent(ctoken), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(j)
          }).then(function (r) {
            if (!r.ok) throw new Error('falha ' + r.status);
            S.pushOn = true;
            return true;
          });
        })
        .then(function (ok) {
          if (ok && ask) {
            toast('Avisos ligados! Para o GPS com a tela apagada, instale o app Android.');
          }
          return ok;
        })
        .catch(function () {
          if (ask) toast('Não consegui ligar os avisos agora. Tente de novo.');
          return false;
        });
    });
  }

  function onlineClick() {
    if (inApp()) {
      var on = !appOnline();
      try { window.BolosApp.setOnline(on); } catch (e) { return; }
      updateOnlineUI();
      toast(on ? 'Online — pode fechar a tela que o GPS continua.'
               : 'Offline — GPS e avisos pausados.');
      return;
    }
    if (S.pushOn) { toast('Os avisos já estão ligados neste aparelho.'); return; }
    registerWebPush(true).then(updateOnlineUI);
  }

  /* ---------------- início ---------------- */

  $('actionBtn').addEventListener('click', function () {
    if (S.status === 3) deliver();
    else startDelivery();
  });
  $('arrivedBtn').addEventListener('click', arrived);
  $('chatForm').addEventListener('submit', sendChat);
  $('gpsRetry').addEventListener('click', retryGps);
  $('codeSubmit').addEventListener('click', submitCode);
  $('codeCancel').addEventListener('click', closeCodeModal);
  $('codeInput').addEventListener('input', function () {
    this.value = onlyDigits(this.value).slice(0, 4);
  });
  $('codeInput').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); submitCode(); }
  });
  $('onlineBtn').addEventListener('click', onlineClick);
  $('dayConfig').addEventListener('click', function (ev) {
    ev.preventDefault();
    try { window.BolosApp.openSettings(); } catch (e) {}
  });
  $('dayList').addEventListener('click', function (ev) {
    var item = ev.target.closest ? ev.target.closest('[data-open]') : null;
    if (item) openDayOrder(item.getAttribute('data-open'));
  });

  boot();
})();
