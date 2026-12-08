/* Service worker só do app do motoboy (escopo /motoboy/).
   Sem cache/fetch: serve apenas para receber o aviso "Nova entrega".
   Dentro do APK o aviso vem do serviço nativo, não daqui. */

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  var num = d.num ? String(d.num) : '';
  var title = d.title || (num ? 'Nova entrega #' + num + ' 🛵' : 'Nova entrega 🛵');
  var opts = {
    body: d.body || 'Pode vir para a loja retirar o pedido.',
    icon: '/icons/icon-192.png',
    badge: '/icons/apple-touch-icon.png',
    tag: d.tag || ('call-' + num),
    renotify: true,
    vibrate: [300, 120, 300, 120, 300],
    requireInteraction: true,
    data: { url: d.url || '/motoboy/', num: num, calls: Number(d.calls) || 0 }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var data = e.notification.data || {};
  var target = data.url || '/motoboy/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      var i, c;
      for (i = 0; i < list.length; i++) {
        c = list[i];
        if (c.url.indexOf('/motoboy') === -1) continue;
        return c.focus().then(function (win) {
          if (win && win.navigate) return win.navigate(target);
          return win;
        });
      }
      return self.clients.openWindow(target);
    })
  );
});
