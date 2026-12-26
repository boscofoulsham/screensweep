// Pebble: a pretend mobile app (plain JS, no build step) with one planted bug per screensweep check.
// window.DEMO_FIXED = true switches every bug off, which is how the tests prove there are no false positives.
(function () {
  const FIXED = Boolean(window.DEMO_FIXED);
  if (FIXED) document.documentElement.classList.add('fixed');
  const app = document.getElementById('app');
  const timers = [];
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  function savedName() {
    return localStorage.getItem('pebble-name') || 'Sam';
  }

  const screens = {
    '/': () => {
      document.title = 'Home';
      app.innerHTML = `
        <h1>Today</h1>
        <p class="synced">Last synced 2 min ago</p>
        <div class="card tip">
          <span>Tip: drag a card to reorder it.</span>
          <button class="close" aria-label="Dismiss tip">×</button>
        </div>
        <div id="streak-slot">${FIXED ? '<div class="card"><strong>Your streak: 5 days</strong></div>' : ''}</div>
        <div class="card"><h2>Up next</h2><p>Reading club, 7pm</p></div>`;
      if (!FIXED) {
        // BUG (console-error): a failed avatar load is logged on every visit.
        console.error('Failed to load avatar for user 42');
        // BUG (flicker): the streak card shows up, then a second render removes it.
        later(300, () => {
          const slot = document.getElementById('streak-slot');
          if (slot) slot.innerHTML = '<div class="card"><strong>Your streak: 5 days</strong></div>';
        });
        later(600, () => {
          const slot = document.getElementById('streak-slot');
          if (slot) slot.innerHTML = '';
        });
      }
    },

    '/friends': () => {
      document.title = 'Friends';
      const group = (label) => `<div class="card"><strong id="group-label">${label}</strong><p>Shared list: Groceries</p></div>`;
      app.innerHTML = `<h1>Friends</h1><div id="group">${group('You + Sam')}</div>
        <a class="btn" href="/invite" data-link>Invite someone</a>`;
      if (!FIXED) {
        // BUG (flicker): a stale cache briefly says Sam has not joined, then the fresh data puts it back.
        later(300, () => {
          const g = document.getElementById('group');
          if (g) g.innerHTML = group('Invite Sam');
        });
        later(650, () => {
          const g = document.getElementById('group');
          if (g) g.innerHTML = group('You + Sam');
        });
      }
    },

    '/quiz': () => {
      document.title = 'Quiz';
      app.innerHTML = `<h1>Quiz</h1>
        <div class="card"><h2>Which planet is the largest?</h2>
          <p class="tick" data-testid="answer-tick" ${FIXED ? 'hidden' : ''}>✓ Correct</p>
        </div>
        <div class="options">
          <button class="btn secondary" data-answer="Mars">Mars</button>
          <button class="btn secondary" data-answer="Jupiter">Jupiter</button>
          <button class="btn secondary" data-answer="Venus">Venus</button>
        </div>`;
      // BUG (tick before answering): the tick is visible before any answer is chosen.
      app.querySelectorAll('[data-answer]').forEach((b) =>
        b.addEventListener('click', () => {
          const tick = app.querySelector('[data-testid="answer-tick"]');
          tick.hidden = b.dataset.answer !== 'Jupiter';
          tick.textContent = b.dataset.answer === 'Jupiter' ? '✓ Correct' : '';
        }),
      );
    },

    '/profile': () => {
      document.title = 'Profile';
      app.innerHTML = `<h1>Profile</h1>
        <div class="name-row"><div class="name">Alexandra Montgomery-Smith</div><span class="badge">PRO</span></div>
        <p class="muted">Member since 2024</p>
        <div class="stats">
          <div class="card"><strong>128</strong><br />Notes</div>
          <div class="card"><strong>14</strong><br />Lists</div>
          <div class="card"><strong>6</strong><br />Friends</div>
        </div>`;
    },

    '/settings': () => {
      document.title = 'Settings';
      const name = savedName();
      app.innerHTML = `<div class="header">Settings</div>
        <div class="settings-body stack">
          <p class="muted" style="margin-bottom: 14px">Account</p>
          <h2 data-testid="saved-name">${esc(name)}</h2>
          <p class="hint">Your name is shown to friends you invite.</p>
          <div><label for="name">Display name</label><input id="name" type="text" value="${esc(name)}" /></div>
          <button class="btn" id="save">Save</button>
          <p><span class="pill">Notifications paused today</span></p>
        </div>`;
      document.getElementById('save').addEventListener('click', () => {
        const value = document.getElementById('name').value.trim() || 'Sam';
        document.querySelector('[data-testid="saved-name"]').textContent = value;
        if (FIXED) {
          localStorage.setItem('pebble-name', value);
        } else {
          // BUG (revert): a stale server response overwrites the new name 800 ms later.
          later(800, () => {
            const h = document.querySelector('[data-testid="saved-name"]');
            if (h) h.textContent = savedName();
          });
        }
      });
    },

    '/invite': () => {
      document.title = 'Invite';
      app.innerHTML = `<h1>Invite</h1><p>Invite Sam to your group so you can share lists.</p>
        <a class="btn" href="/invite/confirm" data-link>Invite Sam</a>`;
    },

    '/invite/confirm': () => {
      document.title = 'Confirm invite';
      app.innerHTML = `<h1>Confirm</h1><p>Send an invite to Sam?</p>
        <button class="btn" id="send">Send invite</button>`;
      document.getElementById('send').addEventListener('click', () => {
        // BUG (dead loop): sending goes back to the invite screen instead of the confirmation.
        navigate(FIXED ? '/invite/sent' : '/invite');
      });
    },

    '/invite/sent': () => {
      document.title = 'Invite sent';
      app.innerHTML = `<h1>Done</h1><p>Invite sent to Sam.</p><a class="btn" href="/friends" data-link>Back to friends</a>`;
    },
  };

  function render() {
    while (timers.length) clearTimeout(timers.pop());
    const path = location.pathname.replace(/\/+$/, '') || '/';
    const screen = screens[path];
    if (screen) screen();
    else {
      document.title = 'Not found';
      app.innerHTML = '<h1>Not found</h1><p><a href="/" data-link>Go home</a></p>';
    }
    document.querySelectorAll('.tabs a').forEach((a) => {
      if (a.getAttribute('href') === path) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function navigate(to) {
    history.pushState({}, '', to + location.search);
    render();
  }

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (!a) return;
    e.preventDefault();
    navigate(a.getAttribute('href'));
  });
  window.addEventListener('popstate', render);
  render();
})();
