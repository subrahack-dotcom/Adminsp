// Shows the shop's notifications as browser pushes (server/src/push.js sends { title, body, tag }).
// It only listens for pushes: it has no fetch handler and caches nothing, so it can never serve a stale page.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = typeof data.title === "string" && data.title ? data.title : "Notification";
  // icon: the shop's coloured logo beside the text. badge: the white-only logo the phone shows small in its status bar.
  const options = { body: typeof data.body === "string" ? data.body : "", icon: "/push-icon.png", badge: "/push-badge.png" };
  if (typeof data.tag === "string") options.tag = data.tag;
  event.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => {
      const tab = open.find((client) => "focus" in client);
      return tab ? tab.focus() : self.clients.openWindow("/");
    }),
  );
});
