/**
 * Service Worker básico para permitir instalar "Guías autónomas" como PWA.
 * Guarda en caché los archivos estáticos de la interfaz y deja pasar siempre
 * las peticiones a la API (/api/*) hacia la red.
 */

const NOMBRE_CACHE = 'guias-autonomas-v3';
const ARCHIVOS_ESTATICOS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

// Al instalar el Service Worker, guardamos la interfaz base en caché
self.addEventListener('install', (evento) => {
  evento.waitUntil(
    caches.open(NOMBRE_CACHE).then((cache) => cache.addAll(ARCHIVOS_ESTATICOS))
  );
  self.skipWaiting();
});

// Al activar, eliminamos cachés de versiones anteriores
self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches.keys().then((claves) =>
      Promise.all(
        claves
          .filter((clave) => clave !== NOMBRE_CACHE)
          .map((clave) => caches.delete(clave))
      )
    )
  );
  self.clients.claim();
});

// Interceptamos peticiones: las de /api/ siempre van al servidor;
// el resto intenta red primero y usa caché como respaldo si falla la conexión.
self.addEventListener('fetch', (evento) => {
  const url = new URL(evento.request.url);

  if (
    evento.request.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/capturas/') ||
    url.pathname.startsWith('/guias/')
  ) {
    return;
  }

  evento.respondWith(
    fetch(evento.request)
      .then((respuestaRed) => {
        const copia = respuestaRed.clone();
        caches.open(NOMBRE_CACHE).then((cache) => cache.put(evento.request, copia));
        return respuestaRed;
      })
      .catch(() => caches.match(evento.request))
  );
});
