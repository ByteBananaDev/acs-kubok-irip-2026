/* B277 LIGHTTHEME1: apply the saved theme before the page paints.
   Loaded in <head> of every page right after theme.css. Dark stays the
   default; light uses theme-light.css (generated, html[data-theme="light"]). */
(function () {
  var t = 'dark';
  try { t = localStorage.getItem('acsTheme') === 'light' ? 'light' : 'dark'; } catch (_) {}
  var d = document.documentElement;
  d.setAttribute('data-theme', t);
  var p = location.pathname.replace(/\.html$/, '').replace(/\/+$/, '') || '/';
  d.setAttribute('data-acs-page', p);
})();
