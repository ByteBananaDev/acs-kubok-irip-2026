// External bootstrap works with script-src 'self'; no inline token or remote CDN.
window.CESIUM_BASE_URL = new URL('./cesium/', document.currentScript.src).href;
