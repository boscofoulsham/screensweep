// tiny history router shared by the reviewer apps
window.go = function (path) { history.pushState({}, '', path); window.render(); window.scrollTo(0, 0); };
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-href]');
  if (a) { e.preventDefault(); go(a.getAttribute('data-href')); }
  const b = e.target.closest('[data-back]');
  if (b) { e.preventDefault(); history.back(); }
});
window.addEventListener('popstate', () => window.render());
