// Flashlink API endpoint configuration.
// Local development uses the local FastAPI server.
// After deploying the backend, set the production URL below, for example:
// window.FLASHLINK_API_BASE = 'https://flashlink-media-engine.onrender.com';
(() => {
  const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  window.FLASHLINK_API_BASE = window.FLASHLINK_API_BASE || (isLocal ? 'http://127.0.0.1:8000' : '');
})();
