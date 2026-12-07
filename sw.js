const CACHE_NAME = "pulsefolio-v11";
// 상대 경로: PC 서버(/)와 GitHub Pages(/저장소이름/) 양쪽에서 동작합니다.
const APP_SHELL = [
  "./",
  "index.html",
  "styles.css",
  "manifest.webmanifest",
  "assets/icon.svg",
  "assets/icon-maskable.svg",
  "src/app.js",
  "src/api-client.js",
  "src/backtest.js",
  "src/chart.js",
  "src/config.js",
  "src/demo-data.js",
  "src/push-client.js",
  "src/format.js",
  "src/sell-alerts-view.js",
  "src/signal-engine.js",
  "src/store.js"
];

// 앱 코드는 항상 최신을 먼저 받아야 합니다.
// 예전에는 캐시를 먼저 쓰다 보니 화면이 갱신되지 않는 문제가 있었습니다.
function isAppCode(pathname) {
  return pathname === "/"
    || pathname.endsWith(".html")
    || pathname.endsWith(".js")
    || pathname.endsWith(".css")
    || pathname.endsWith(".webmanifest");
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.includes("/api/") || url.origin !== self.location.origin) {
    event.respondWith(fetch(event.request));
    return;
  }

  if (event.request.method !== "GET") return;
  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin && isAppCode(url.pathname)) {
    // 네트워크 우선: 최신 코드를 받고, 끊겼을 때만 캐시로 대체합니다.
    // cache: "no-cache" → 브라우저 HTTP 캐시(GitHub Pages 10분)를 건너뛰고 서버에 새 버전을 확인합니다.
    event.respondWith(
      fetch(event.request.url, { cache: "no-cache", credentials: "same-origin" })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || caches.match("index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && sameOrigin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      });
    })
  );
});

// 서버가 보낸 웹 푸시: 앱이 닫혀 있어도 기기 알림을 띄웁니다.
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  event.waitUntil(self.registration.showNotification(data.title || "Pulsefolio 매도알림", {
    body: data.body || "새 매도 신호가 있습니다.",
    icon: "assets/icon.svg",
    badge: "assets/icon.svg",
    tag: data.tag || "pulsefolio-sell",
    renotify: true,
    data: { url: data.url || "./#alerts" }
  }));
});

// 알림을 누르면 열려 있는 앱 창의 매도알림 탭으로 가거나 새로 엽니다.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "./#alerts", self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const existing = windows.find((client) => "focus" in client);
      if (existing) {
        existing.postMessage({ type: "open-alerts" });
        return existing.focus();
      }
      return self.clients.openWindow(target);
    })
  );
});
