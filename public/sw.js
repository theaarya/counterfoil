// Counterfoil used to send phone notifications. A browser that turned them on still has a worker from then: this one
// takes its place and then removes itself, and the browser's sign-up for notifications goes with it.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.registration.unregister()));
