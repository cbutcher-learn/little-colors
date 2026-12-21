/* Little Colors: offline support
 *
 * What this does
 *  - Saves the app's files on the iPad so the app opens and works with no internet.
 *  - Whenever the iPad IS online, the newest index.html is fetched first, so uploading a new
 *    version to GitHub shows up with no extra steps (and never gets "stuck" on an old copy).
 *  - If the network is down or slow (more than NAV_TIMEOUT_MS), the saved copy opens instead.
 *
 * Your pictures and colouring are NOT stored here. They live in the app's database (IndexedDB),
 * which this file never touches, so updating or clearing this cache can never delete pictures.
 *
 * RULES FOR EDITING THIS FILE (important)
 *  - Keep the "fail-open" wrapper in the fetch handler. A worker that blocks the app from opening
 *    cannot be repaired by simply uploading a fixed copy (the browser only checks for a new worker
 *    after a page has loaded). Any change to this file should be tested offline, online, and with an
 *    injected error before it is uploaded. When in doubt, do not change this file.
 *
 * WHEN TO CHANGE CACHE_NAME
 *  - Bump it (little-colors-v2 -> little-colors-v3) ONLY if you change the icons, manifest.json,
 *    or the pdf.js files in lib/. Changing index.html never needs a bump.
 *  - Changing this file at all makes iPads pick up the new worker automatically.
 */
const CACHE_NAME = "little-colors-v2";

// Must all save, or the install fails visibly (so a half-saved app is never left behind)
const CORE = [
  "./index.html",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

// PDF import needs these. Saved on a best-effort basis so a missing file can't block everything else.
const PDFJS = [
  "./lib/pdf.min.js",
  "./lib/pdf.worker.min.js"
];

const NAV_TIMEOUT_MS = 3000;   // how long to wait for the network before using the saved copy

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // "reload" skips the browser's own copy (GitHub Pages lets browsers keep files for 10 minutes)
    await cache.addAll(CORE.map((u) => new Request(u, { cache: "reload" })));
    await Promise.all(PDFJS.map((u) =>
      cache.add(new Request(u, { cache: "reload" }))
        .catch((err) => console.warn("Could not save for offline use:", u, err))
    ));
  })());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  try {
    const req = event.request;
    if (req.method !== "GET") return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;          // other websites: leave to the browser
    if (url.searchParams.has("vcheck")) return;               // the app's "is there a newer version?" check must use the network

    const work = req.mode === "navigate" ? handleNavigation(event) : cacheFirst(event);

    // FAIL-OPEN SAFETY NET. Please never remove this.
    // If anything in this file goes wrong, step aside and ask the network directly, like a normal website.
    // Without it, a bug here could stop the app from opening at all, and a broken worker can't be
    // repaired by uploading a fixed one, because the browser only looks for a new worker AFTER a page loads.
    event.respondWith(work.catch((err) => {
      console.warn("Service worker problem, using the network instead:", err);
      return fetch(req);
    }));
  } catch (err) {
    // not calling respondWith means the browser handles this request normally
  }
});

/* Opening the app: newest page from the network if it answers in time, otherwise the saved copy */
async function handleNavigation(event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match("./index.html");

  const network = fetch("./index.html", { cache: "no-cache" }).then(async (res) => {
    if (res && res.ok) await cache.put("./index.html", res.clone());
    return res;
  });
  event.waitUntil(network.catch(() => {}));   // keep refreshing the saved copy even after answering from it

  if (!cached) return network;                // very first run: nothing saved yet, so wait for the network

  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS));
  try {
    const res = await Promise.race([network, timeout]);
    if (res && res.ok) return res;
  } catch (err) { /* offline: fall through to the saved copy */ }
  return cached;
}

/* Icons, manifest, pdf.js: saved copy first; fetched and saved if somehow missing */
async function cacheFirst(event) {
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(event.request, { ignoreSearch: true });
  if (hit) return hit;
  try {
    const res = await fetch(event.request);
    if (res && res.ok && res.type === "basic") event.waitUntil(cache.put(event.request, res.clone()));
    return res;
  } catch (err) {
    return Response.error();
  }
}
