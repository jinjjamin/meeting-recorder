// 오프라인에서도 앱 화면이 열리도록 기본 파일을 저장해 둡니다.
// 홈 화면 앱이 옛 버전에 머물지 않도록, 인터넷이 되면 항상 서버에서 최신 파일을 받아요.
const CACHE = "meeting-v19";
const FILES = ["./", "index.html", "style.css", "app.js", "convert.js", "icon.svg", "icon-192.png", "icon-512.png",
  "apple-touch-icon.png", "manifest.webmanifest"];

self.addEventListener("install", (e) => {
  // cache: "reload" → 휴대폰에 남은 옛 파일 말고 서버의 새 파일로 저장
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

// 네트워크 우선 (휴대폰의 HTTP 캐시도 거치지 않고 서버에 새 버전이 있는지 확인), 안 되면 저장본
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request.url, { cache: "no-cache", credentials: "same-origin" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
