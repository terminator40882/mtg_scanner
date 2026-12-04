// Service Worker: Offline-Cache + Cross-Origin-Isolation.
// GitHub Pages kann keine HTTP-Header setzen. Für WASM-Threads (SharedArrayBuffer)
// braucht die Seite aber COOP/COEP. Diese Header setzt hier der Service Worker
// auf alle Antworten der eigenen Origin.
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL, addPlugins } from 'workbox-precaching';
import { registerRoute, NavigationRoute, setDefaultHandler } from 'workbox-routing';
import { CacheFirst, NetworkOnly, StaleWhileRevalidate } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

const isolation = {
  handlerWillRespond: async ({ request, response }) => {
    if (!response || response.status === 0 || response.type === 'opaque') return response;
    if (new URL(request.url).origin !== self.location.origin) return response;
    const headers = new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};

addPlugins([isolation]);
// ?v=<hash> an Worker-URLs beim Precache-Abgleich ignorieren
precacheAndRoute(self.__WB_MANIFEST, { ignoreURLParametersMatching: [/^v$/, /^utm_/] });
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')));

const sameOrigin = (url) => url.origin === self.location.origin;

// Große Assets (Modelle, ONNX Runtime, OpenCV): einmal laden, dann aus dem Cache.
// Die URLs tragen ?v=<hash>, neue Versionen landen also unter neuem Schlüssel.
registerRoute(
  ({ url }) => sameOrigin(url) && /\/(models|vendor)\//.test(url.pathname),
  new CacheFirst({
    cacheName: 'mtg-big-assets',
    plugins: [isolation, new ExpirationPlugin({ maxEntries: 16, purgeOnQuotaError: false })],
  }),
);

// Kartendatenbank: sofort aus dem Cache, im Hintergrund aktualisieren
registerRoute(
  ({ url }) => sameOrigin(url) && url.pathname.endsWith('/data/cards.json'),
  new StaleWhileRevalidate({ cacheName: 'mtg-data', plugins: [isolation] }),
);

setDefaultHandler(new NetworkOnly({ plugins: [isolation] }));

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
