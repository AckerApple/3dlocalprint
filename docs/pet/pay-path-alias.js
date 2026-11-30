// GitHub Pages returns the 404 shell for dynamic paths. Keep the token out of
// all subsequent request URLs by moving it to the existing checkout fragment.
(() => {
  const match = /^\/pay\/([A-Za-z0-9_-]{22})\/?$/.exec(window.location.pathname);
  if (match) window.location.replace("/pay/#" + match[1]);
})();
