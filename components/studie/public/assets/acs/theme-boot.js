/* Copied from ACS public/assets/theme-boot.js (sha256 a240ebe8b9535f794c500d567a9b96afcd260b83fa17537427aa1837a1aeba57). Do not edit here: change the ACS file and run "npm run sync-acs-styles" in components/studie. */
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
