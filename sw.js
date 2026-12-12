/* Delícias do Aleff · Bolos — service worker (v36)
   pré-cache do app shell, cache-first com atualização em segundo plano */

var CACHE = 'sc-bolos-20261212cardbrasa';

var SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './privacidade/',
  './privacidade/index.html',
  './icons/icon-192.png?v=icone20261208',
  './icons/icon-512.png?v=icone20261208',
  './icons/maskable-512.png?v=icone20261208',
  './icons/monochrome-512.png?v=icone20261208',
  './icons/apple-touch-icon.png?v=icone20261208',
  './icons/cats/bolo-aniversario.webp?v=icone20261212b',
  './icons/cats/bolo-amarelo.webp?v=icone20261212b',
  './icons/cats/torta-frutas.webp?v=icone20261212b',
  './icons/cats/lanche-suco.webp?v=icone20261212b',
  './icons/cats/bolo-pistache.webp?v=icone20261212b',
  './icons/cats/kit-presente.webp?v=icone20261212b',
  './icons/cats/festa.webp?v=icone20261212b',
  './icons/cats/kit-festa.webp?v=icone20261212b',
  './icons/cats/chocolate.webp?v=icone20261212b',
  './icons/cats/cupcakes.webp?v=icone20261212b',
  './icons/cats/paes.webp?v=icone20261212b',
  './icons/cats/cupcake-festa.webp?v=icone20261212b',
  './icons/cats/sanduiche.webp?v=icone20261212b',
  './icons/cats/batata-frita.webp?v=icone20261212b',
  './icons/cats/sushi.webp?v=icone20261212b',
  './icons/cats/bolo-pistache-2.webp?v=icone20261212b',
  './icons/cats/pao-queijo.webp?v=icone20261212b',
  './icons/cats/stroopwafel.webp?v=icone20261212b',
  './icons/cats/hamburguer.webp?v=icone20261212b',
  './icons/cats/biscoitos.webp?v=icone20261212b',
  './icons/cats/batata-frita-2.webp?v=icone20261212b',
  './icons/cats/frango-frito.webp?v=icone20261212b',
  './icons/cats/avocado-toast.webp?v=icone20261212b',
  './icons/cats/combo-trio.webp?v=icone20261212b',
  './icons/cats/frappe.webp?v=icone20261212b',
  './img/bolo-chocolate.webp',
  './img/bolo-morango.webp',
  './img/bolo-cenoura.webp',
  './img/bolo-redvelvet.webp',
  './img/fatia-chocolate.webp',
  './img/fatia-morango.webp',
  './img/torta-limao.webp',
  './img/torta-maracuja.webp',
  './img/docinhos.webp',
  './img/kit-festa.webp',
  './img/bebida.webp',
  './img/banner-bolos.webp',
  './img/logo-bolos-mark.png',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
  './vendor/leaflet/images/layers.png',
  './vendor/leaflet/images/layers-2x.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return c.addAll(SHELL).catch(function () { /* segue instalando mesmo com falha parcial */ });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;

  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== location.origin) return; /* fontes e WhatsApp vão direto à rede */
  if (url.pathname.indexOf('/api/') === 0) return; /* API do painel: sempre da rede */
  if (url.pathname.indexOf('/painel') === 0) return; /* painel admin nunca vem do cache */
  if (url.pathname.indexOf('/pedidos') === 0) return; /* quadro de pedidos sempre da rede */
  if (url.pathname.indexOf('/motoboy') === 0) return; /* link do motoboy tem token na URL: nunca cachear */

  /* navegação (HTML): rede primeiro, cache só como reserva offline —
     assim uma página nova nunca fica presa numa versão velha */
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return caches.match(req); })
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });

      return hit || network;
    })
  );
});

/* ---------------- avisos push (a caminho / entregue) ---------------- */

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  var num = d.num ? String(d.num) : '';
  var status = Number(d.status) || 3;
  var promo = !!d.promo;
  var title = d.title || (num ? 'Pedido #' + num : 'Delícias do Aleff');
  var opts = {
    body: d.body || 'Seu pedido atualizou.',
    icon: 'icons/icon-192.png',
    badge: 'icons/apple-touch-icon.png',
    tag: d.tag || ('order-' + num),
    renotify: true,
    vibrate: [200, 100, 200],
    requireInteraction: (!promo && (status === 3 || status === 11 || status === 12)) || !!d.panel,
    data: { url: d.url || './', num: num, status: status }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var data = e.notification.data || {};
  var target = data.url || './';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      var i, c;
      /* aviso de pedido novo: foca o painel e abre a aba Pedidos */
      if (data.panel) {
        for (i = 0; i < list.length; i++) {
          c = list[i];
          if (c.url.indexOf('/painel') === -1) continue;
          return c.focus().then(function (win) {
            if (win) win.postMessage({ type: 'push-orders' });
            return win;
          });
        }
        return clients.openWindow(target);
      }
      for (i = 0; i < list.length; i++) {
        c = list[i];
        /* painel, quadro e app do motoboy não são o app do cliente */
        if (c.url.indexOf('/painel') !== -1 || c.url.indexOf('/pedidos') !== -1 ||
            c.url.indexOf('/motoboy') !== -1) continue;
        return c.focus().then(function (win) {
          if (win && data.num) win.postMessage({ type: 'push-track', num: String(data.num) });
          return win;
        });
      }
      return clients.openWindow(target);
    })
  );
});
