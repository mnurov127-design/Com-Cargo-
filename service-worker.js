/* Com Cargo PWA: lifecycle only. No fetch handler, no request interception, no caching. */
self.addEventListener("install", function () {
  self.skipWaiting();
});
self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});
