// Reviewer round 9: a tiny pushState router shared by the review apps.
window.App = (function () {
  const routes = [];
  let cleanup = [];
  function on(pattern, render) { routes.push({ re: new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), render }); }
  function later(fn, ms) { const t = setTimeout(fn, ms); cleanup.push(() => clearTimeout(t)); }
  function go(path, replace) { if (replace) history.replaceState({}, '', path); else history.pushState({}, '', path); render(); }
  function render() {
    cleanup.forEach((f) => f()); cleanup = [];
    const path = location.pathname;
    for (const r of routes) { const m = path.match(r.re); if (m) { const root = document.getElementById('root'); root.innerHTML = ''; r.render(root, ...m.slice(1)); return; } }
    document.getElementById('root').innerHTML = '<div class="pad"><span>Not found</span></div>';
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-go]');
    if (a) { e.preventDefault(); go(a.getAttribute('data-go')); return; }
    const b = e.target.closest('[data-back]');
    if (b) { e.preventDefault(); if (history.length > 1 && history.state && history.state.inApp) history.back(); else go(b.getAttribute('data-back'), true); }
  });
  window.addEventListener('popstate', render);
  const push = history.pushState.bind(history);
  history.pushState = (s, t, u) => push({ ...(s || {}), inApp: true }, t, u);
  return { on, go, render, later, h: (s) => s };
})();
