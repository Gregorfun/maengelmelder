// Service Worker: cacht nur die App-Oberfläche (Shell). Die API läuft immer über das Netz.
// Strategie „Netz zuerst“: online immer aktuell, offline wenigstens die Oberfläche.
const CACHE = 'mm-shell-v41';
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/app.css',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/js/app.js',
  '/js/api.js',
  '/js/util.js',
  '/js/constants.js',
  '/js/components.js',
  '/js/dialog.js',
  '/js/lightbox.js',
  '/js/media.js',
  '/js/i18n.js',
  '/js/views/login.js',
  '/js/views/account.js',
  '/js/views/report-form.js',
  '/js/views/my-reports.js',
  '/js/views/workshop.js',
  '/js/views/order-panel.js',
  '/js/views/admin.js',
  '/js/views/roles-matrix.js',
  '/js/views/vehicle.js',
  '/js/views/vehicles.js',
  '/js/views/page-viewer.js',
  '/js/views/dispo.js',
  '/js/views/calendar.js',
  '/js/views/my-orders.js',
  '/js/views/inspections.js',
  '/js/inspections-ui.js',
  '/js/inspection-import-ui.js',
  '/js/views/training.js',
  '/js/views/onboarding.js',
  '/js/vehicle-dialog.js',
  '/js/repair-help-view.js', '/js/repair-tools.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/druck/')) return; // immer Netz

  const isShell = req.mode === 'navigate' || SHELL.includes(url.pathname);
  if (!isShell) return;

  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && req.mode !== 'navigate') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(url.pathname, copy));
      }
      return res;
    } catch {
      const cached = await caches.match(req.mode === 'navigate' ? '/index.html' : url.pathname);
      return cached || Response.error();
    }
  })());
});
