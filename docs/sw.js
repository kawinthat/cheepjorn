// Runs in the background on the phone: receives notifications and keeps the app opening offline.

const VERSION = "cheepjorn-2";
const SHELL = [
  "./", "styles.css", "js/app.js", "js/account.js", "js/api.js", "js/charts.js", "js/config.js", "js/dom.js", "js/format.js", "js/views.js",
  "fonts/anuphan-thai.woff2", "fonts/anuphan-latin.woff2", "icons/icon-192.png", "manifest.webmanifest",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "no-cache" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("cheepjorn-") && key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Newest version first, saved copy when offline. Health data goes to another address and is never stored here.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !url.href.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      // Ask the server every time whether the file changed. Otherwise the browser may mix old and new files for ten minutes after an update.
      const fresh = await (e.request.mode === "navigate" ? fetch(e.request) : fetch(e.request, { cache: "no-cache" }));
      if (fresh.ok) cache.put(e.request, fresh.clone());
      return fresh;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) ?? (await cache.match("./")) ?? Response.error();
    }
  })());
});

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown with the defaults below */ }
  e.waitUntil(self.registration.showNotification(m.title ?? "ชีพจร", {
    body: m.body ?? "มีสรุปใหม่", tag: m.tag, lang: "th", icon: "icons/icon-192.png", badge: "icons/badge.png", data: { open: m.open ?? "#/" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const open = e.notification.data?.open ?? "#/";
  e.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const mine = windows.find((w) => w.url.startsWith(self.registration.scope));
    if (mine) {
      await mine.focus();
      mine.postMessage({ open });
    } else {
      await self.clients.openWindow(self.registration.scope + open);
    }
  })());
});
