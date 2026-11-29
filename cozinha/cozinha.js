/* Cozinha — quadro de produção (novos → em preparo).
   Mostra só o que a cozinha precisa: itens, quantidades, extras e observações. */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var PIN_KEY = 'sc-admin-pin';
  var pin = localStorage.getItem(PIN_KEY) || '';
  var POLL = 5000;

  var orders = [];
  var seen = {};            /* num → true: já avisado */
  var firstLoad = true;
  var timer = null;
  var busy = {};            /* num → true: ação em andamento */
  var soundOn = localStorage.getItem('sc-orders-sound') !== 'off';
  var audio = null;

  // ---------------------------------------------------------------- util

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function ago(ts) {
    var t = Number(ts) || 0;
    if (!t) return '';
    var s = Math.max(0, Math.floor(Date.now() / 1000 - t));
    if (s < 60) return 'agora';
    var m = Math.floor(s / 60);
    if (m < 60) return 'há ' + m + ' min';
    var h = Math.floor(m / 60);
    return 'há ' + h + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }

  function when(o) {
    if (!o.createdAt) return o.time || '—';
    return new Date(Number(o.createdAt) * 1000).toLocaleTimeString('pt-BR',
      { hour: '2-digit', minute: '2-digit' });
  }

  function toast(msg) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, 2600);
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
          throw e;
        }
        return d;
      });
    });
  }

  // ---------------------------------------------------------------- som

  function unlockAudio() {
    if (audio) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { audio = new AC(); } catch (e) { audio = null; }
  }

  function chime() {
    if (!soundOn || !audio) return;
    if (audio.state === 'suspended') audio.resume();
    var t0 = audio.currentTime;
    [880, 1174.7].forEach(function (f, i) {
      var o = audio.createOscillator();
      var g = audio.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.35, t0 + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.18 + 0.5);
      o.connect(g);
      g.connect(audio.destination);
      o.start(t0 + i * 0.18);
      o.stop(t0 + i * 0.18 + 0.55);
    });
    if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
  }

  function updateSoundBtn() {
    var b = $('#soundBtn');
    b.textContent = soundOn ? '🔔' : '🔕';
    b.classList.toggle('on', soundOn);
    b.setAttribute('aria-label', soundOn ? 'Desligar som' : 'Ligar som');
  }

  $('#soundBtn').addEventListener('click', function () {
    soundOn = !soundOn;
    localStorage.setItem('sc-orders-sound', soundOn ? 'on' : 'off');
    unlockAudio();
    updateSoundBtn();
    if (soundOn) { chime(); requestNotify(); }
  });

  function requestNotify() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') Notification.requestPermission();
  }

  function notifyNew(o) {
    chime();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      try {
        new Notification('Novo pedido na cozinha #' + o.num, {
          body: (o.items || []).map(function (i) { return i.qty + '× ' + i.name; }).join(', '),
          icon: '/icons/icon-192.png',
          tag: 'cozinha-' + o.num
        });
      } catch (e) { /* ignora */ }
    }
  }

  function keepAwake() {
    if (!('wakeLock' in navigator)) return;
    var lock = null;
    function acquire() {
      navigator.wakeLock.request('screen').then(function (l) {
        lock = l;
        l.addEventListener('release', function () { lock = null; });
      }).catch(function () { /* ignora */ });
    }
    acquire();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && !lock) acquire();
    });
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
      unlockAudio();
      requestNotify();
      start();
    }).catch(function (e) {
      err.hidden = false;
      err.textContent = e.status === 401
        ? 'PIN incorreto. O padrão é 1234.'
        : 'Servidor não respondeu (HTTP ' + (e.status || 'sem conexão') + ').';
    });
  });

  // ---------------------------------------------------------------- dados

  function start() {
    $('#login').hidden = true;
    $('#board').hidden = false;
    updateSoundBtn();
    keepAwake();
    fetchOrders();
    clearInterval(timer);
    timer = setInterval(function () {
      if (!document.hidden) fetchOrders();
    }, POLL);
  }

  function fetchOrders() {
    api('/api/admin/orders').then(function (d) {
      var list = (d.orders || []).filter(function (o) {
        return o.channel !== 'pdv';   /* venda de balcão não passa pela cozinha */
      }).sort(function (a, b) {
        return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
      });
      var fresh = list.filter(function (o) {
        return Number(o.status || 1) === 1 && !seen[o.num];
      });
      list.forEach(function (o) { seen[o.num] = true; });
      orders = list;
      render();
      if (!firstLoad && fresh.length) {
        fresh.slice(0, 3).forEach(notifyNew);
        if (fresh.length > 3) toast('+' + (fresh.length - 3) + ' pedidos novos');
      }
      firstLoad = false;
      $('#liveLed').classList.remove('off');
    }).catch(function (e) {
      $('#liveLed').classList.add('off');
      if (e.status === 401) {
        localStorage.removeItem(PIN_KEY);
        pin = '';
        $('#board').hidden = true;
        $('#login').hidden = false;
        $('#loginErr').hidden = false;
        $('#loginErr').textContent = 'Sessão expirada. Entre de novo.';
      }
      /* outros erros: mantém a tela e tenta no próximo ciclo */
    });
  }

  // ---------------------------------------------------------------- render

  function extrasOf(it) {
    var out = [];
    if (it.size) out.push(it.size);
    (it.extras || []).forEach(function (x) {
      var name = typeof x === 'string' ? x : (x && x.name) || '';
      if (name) out.push(name);
    });
    return out;
  }

  function itemHTML(it) {
    var extra = extrasOf(it);
    return '<li class="item">' +
      '<div class="it"><em>' + (Number(it.qty) || 1) + '×</em><b>' + esc(it.name) + '</b></div>' +
      (extra.length ? '<small>' + esc(extra.join(' · ')) + '</small>' : '') +
      (it.note ? '<span class="note">📝 ' + esc(it.note) + '</span>' : '') +
      '</li>';
  }

  function cardHTML(o) {
    var st = Number(o.status || 1);
    var state = st === 1 ? 'new' : (o.readyAt ? 'ready' : 'doing');
    var wait = ago(o.createdAt);
    var foot;
    if (state === 'new') {
      foot = '<button type="button" class="act start" data-act="start"' + (busy[o.num] ? ' disabled' : '') + '>▶ Começar preparo</button>';
    } else if (state === 'doing') {
      foot = '<button type="button" class="act back" data-act="back"' + (busy[o.num] ? ' disabled' : '') + '>↩</button>' +
        '<button type="button" class="act ready" data-act="ready"' + (busy[o.num] ? ' disabled' : '') + '>✓ Pronto</button>';
    } else {
      foot = '<button type="button" class="act back" data-act="unready"' + (busy[o.num] ? ' disabled' : '') + '>↩ Voltar ao preparo</button>';
    }
    return '<article class="card ' + state + '" data-num="' + esc(o.num) + '">' +
      '<div class="ch"><span class="num">#' + esc(o.num) + '</span>' +
      '<span class="when">' + esc(when(o)) + (wait ? ' · ' + esc(wait) : '') + '</span></div>' +
      '<div class="cust">👤 <b>' + esc(o.name || 'Cliente') + '</b></div>' +
      '<ul class="items">' + (o.items || []).map(itemHTML).join('') + '</ul>' +
      (o.note ? '<p class="order-note"><span>Observação do pedido</span>' + esc(o.note) + '</p>' : '') +
      (state === 'ready'
        ? '<p class="waiting">🛵 Aguardando o motoboy — o aviso ao cliente sai quando ele sair para entrega.</p>'
        : '') +
      '<div class="foot">' + foot + '</div>' +
      '</article>';
  }

  function render() {
    var list = orders.filter(function (o) {
      var st = Number(o.status || 1);
      return st === 1 || st === 2;
    });
    var news = list.filter(function (o) { return Number(o.status || 1) === 1; });
    var ready = list.filter(function (o) { return Number(o.status || 1) === 2 && o.readyAt; });
    var doing = list.filter(function (o) { return Number(o.status || 1) === 2 && !o.readyAt; });

    $('#cNew').textContent = news.length;
    $('#cDoing').textContent = doing.length;
    $('#cReady').textContent = ready.length;
    $('#pendingCount').hidden = news.length === 0;
    $('#pendingCount').textContent = news.length;
    document.title = (news.length ? '(' + news.length + ') ' : '') + 'Cozinha — Delícias do Aleff';

    $('#listNew').innerHTML = news.map(cardHTML).join('');
    $('#listDoing').innerHTML = doing.map(cardHTML).join('');
    $('#listReady').innerHTML = ready.map(cardHTML).join('');
    $('#emptyNew').hidden = news.length > 0;
    $('#emptyDoing').hidden = doing.length > 0;
    $('#emptyReady').hidden = ready.length > 0;
  }

  // ---------------------------------------------------------------- ações

  function findOrder(num) {
    return orders.filter(function (x) { return String(x.num) === String(num); })[0];
  }

  function setStatus(num, status) {
    if (busy[num]) return;
    busy[num] = true;
    render();
    api('/api/admin/orders/' + encodeURIComponent(num), {
      method: 'PUT',
      body: { status: status }
    }).then(function () {
      var o = findOrder(num);
      if (o) { o.status = status; delete o.readyAt; }
      if (status === 2) toast('#' + num + ' em preparo');
      if (status === 1) toast('#' + num + ' de volta para novos');
    }).catch(function (e) {
      toast(e.message);
    }).then(function () {
      delete busy[num];
      render();
    });
  }

  /* pronto na cozinha não é "a caminho": não avisa o cliente aqui.
     O aviso só sai quando o motoboy for despachado (status 3). */
  function setReady(num, on) {
    if (busy[num]) return;
    busy[num] = true;
    render();
    api('/api/admin/orders/' + encodeURIComponent(num), {
      method: 'PUT',
      body: { ready: on }
    }).then(function () {
      var o = findOrder(num);
      if (o) {
        if (on) o.readyAt = o.readyAt || Math.floor(Date.now() / 1000);
        else delete o.readyAt;
      }
      toast(on ? '#' + num + ' pronto — aguardando o motoboy'
               : '#' + num + ' de volta ao preparo');
    }).catch(function (e) {
      toast(e.message);
    }).then(function () {
      delete busy[num];
      render();
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var card = b.closest('.card');
    if (!card) return;
    var num = card.getAttribute('data-num');
    var act = b.getAttribute('data-act');
    if (act === 'start') {
      setStatus(num, 2);
    } else if (act === 'ready') {
      setReady(num, true);
    } else if (act === 'unready') {
      setReady(num, false);
    } else if (act === 'back') {
      setStatus(num, 1);
    }
  });

  $('#fullBtn').addEventListener('click', function () {
    var el = document.documentElement;
    var req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else if (req) {
      req.call(el);
    }
  });

  // ---------------------------------------------------------------- início

  updateSoundBtn();
  if (pin) {
    start();
  } else {
    setTimeout(function () { $('#pinInput').focus(); }, 100);
  }
})();
