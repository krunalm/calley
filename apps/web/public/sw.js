/* eslint-env serviceworker */
// Calley Service Worker — Push Notifications
// This runs in a separate thread from the main app.

// ─── Push Event ─────────────────────────────────────────────────────

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'Calley', body: event.data.text() };
  }

  const { title, body, url } = payload;

  // Without a tag each reminder is shown on its own instead of replacing the last one
  const options = {
    body: body || '',
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    data: { url: url || '/' },
  };

  event.waitUntil(self.registration.showNotification(title || 'Calley', options));
});

// ─── Notification Click ─────────────────────────────────────────────

/** Show the page in an open Calley tab, or in a new one. */
async function openPage(url) {
  const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const tab = tabs.find((client) => client.url.startsWith(self.location.origin));
  if (tab) {
    try {
      await tab.focus();
      await tab.navigate(url);
      return;
    } catch {
      // A tab this worker does not control cannot be navigated
    }
  }
  await self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openPage(event.notification.data?.url || '/'));
});

// Take over tabs that were open before the worker was installed
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
