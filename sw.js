/* Delícias do Aleff · Bolos — service worker (v35)
   pré-cache do app shell, cache-first com atualização em segundo plano */

var CACHE = 'sc-bolos-20261212icones2';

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
  './icons/cats/fork_and_knife_with_plate.png',
  './icons/cats/birthday_cake.png?v=icone20261212',
  './icons/cats/cupcake.png',
  './icons/cats/shortcake.png?v=icone20261212',
  './icons/cats/pie.png?v=icone20261212',
  './icons/cats/chocolate_bar.png?v=icone20261212',
  './icons/cats/cookie.png',
  './icons/cats/candy.png',
  './icons/cats/custard.png',
  './icons/cats/doughnut.png',
  './icons/cats/ice_cream.png',
  './icons/cats/honey_pot.png',
  './icons/cats/moon_cake.png',
  './icons/cats/waffle.png',
  './icons/cats/croissant.png',
  './icons/cats/strawberry.png',
  './icons/cats/soft_ice_cream.png',
  './icons/cats/shaved_ice.png',
  './icons/cats/wrapped_gift.png?v=icone20261212',
  './icons/cats/cup_with_straw.png?v=icone20261212',
  './icons/cats/hot_beverage.png',
  './icons/cats/ice.png',
  './icons/cats/partying_face.png?v=icone20261212',
  './icons/cats/chicken_leg.png?v=icone20261212',
  './icons/cats/lanches-burger.png?v=icone20261212',
  './icons/cats/burger-classico.png?v=icone20261212',
  './icons/cats/combo-fritas.png?v=icone20261212',
  './icons/cats/combo-doce.png?v=icone20261212',
  './icons/cats/salgado-assado.png?v=icone20261212',
  './icons/cats/party_popper.png',
  './icons/cats/star.png',
  './icons/cats/lollipop.png',
  './icons/cats/fish_cake.png',
  './icons/cats/pancakes.png',
  './icons/cats/bubble_tea.png',
  './icons/cats/dumpling.png?v=icone20261212',
  './icons/cats/cherries.png',
  './icons/cats/grapes.png',
  './icons/cats/peach.png',
  './icons/cats/melon.png',
  './icons/cats/fortune_cookie.png',
  './icons/cats/jar.png?v=icone20261212',
  './icons/cats/baguette.png',
  './icons/cats/pretzel.png',
  './icons/cats/bagel.png',
  './icons/cats/cheese.png',
  './icons/cats/popcorn.png',
  './icons/cats/peanuts.png',
  './icons/cats/hamburger.png?v=icone20261212',
  './icons/cats/pizza.png',
  './icons/cats/fries.png?v=icone20261212',
  './icons/cats/taco.png',
  './icons/cats/bento.png?v=icone20261212',
  './icons/cats/onigiri.png',
  './icons/cats/canned.png?v=icone20261212',
  './icons/cats/teacup.png',
  './icons/cats/juicebox.png',
  './icons/cats/watermelon.png',
  './icons/cats/lemon.png',
  './icons/cats/tomato.png',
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
