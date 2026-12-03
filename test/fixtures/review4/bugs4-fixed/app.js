const F = window.FIXED;
const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hd = (t, back) => `<header class="hd">${back ? '<button data-back aria-label="Back">←</button>' : '<span style="width:8px"></span>'}<h1>${esc(t)}</h1><button aria-label="Help">?</button></header>`;
const db = { phone: '07700 900456', cards: [], promo: null };
let timers = [];
const later = (ms, f) => timers.push(setTimeout(f, ms));

const views = {
  // Bug 2 (value flickers) and bug 3 (wrong name in dark mode only)
  '/': () => {
    const name = !F && dark() ? 'Jordan' : 'Priya'; // BUG 3: dark header copied from a mock
    later(250, () => { const b = document.getElementById('bal'); if (b) b.textContent = F ? '£1,204.50' : '£1,240.50'; }); // BUG 2: cached balance races the live one
    later(750, () => { const b = document.getElementById('bal'); if (b) b.textContent = '£1,204.50'; });
    return `${hd(`Hi, ${name}`)}<main><div class="card"><div class="muted">Available balance</div><div class="big" id="bal">£1,204.50</div></div>
      <div class="card"><div class="muted">Spending this week</div><div>£212.40 across 14 payments</div></div>
      <button class="btn alt" data-href="/wallet">Wallet</button><button class="btn alt" data-href="/profile/edit">Edit profile</button></main>`;
  },
  // Bug 9: content appears, then disappears
  '/offers': () => {
    later(200, () => { const o = document.getElementById('offers'); if (o) o.innerHTML = '<div class="card"><strong>3 new offers for you</strong><div class="muted">10% back at Greenacre, 5% back at Pillbox, £5 off Dishdash</div></div>'; });
    if (!F) later(850, () => { const o = document.getElementById('offers'); if (o) o.innerHTML = ''; }); // BUG 9: second fetch returns [] and wipes the list
    return `${hd('Offers', true)}<main><p class="muted">Cashback offers picked for you.</p><div id="offers"></div><p class="muted">Offers refresh every Monday.</p></main>`;
  },
  // Bug 1: saved data reverts a second later
  '/profile/edit': () => `${hd('Edit profile', true)}<main><label class="f" for="phone">Mobile number</label><input class="t" id="phone" value="${esc(db.phone)}">
      <button class="btn" id="save">Save changes</button><div class="card"><div class="muted">Number on file</div><div id="onfile">${esc(db.phone)}</div></div></main>`,
  // Bug 4: tick shown before answering
  '/poll': () => `${hd('Team dinner', true)}<main><p>Which night suits you for the team dinner?</p>
      ${['Tuesday', 'Wednesday', 'Thursday'].map((d) => `<button class="opt" data-vote="${d}"><span>${d}</span><span class="tick" data-testid="vote-tick" ${db.vote === d || (!F && !db.vote && d === 'Wednesday') ? '' : 'hidden'}>✓</span></button>`).join('')}
      <p id="voted">${db.vote ? `You voted for ${db.vote}` : 'You have not voted yet'}</p></main>`,
  // Bug 5: large-text-only overlap
  '/stats': () => `${hd('Insights', true)}<main>
      ${F ? '<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><span class="muted" style="font-size:16px">Spent this month</span><span style="font-size:24px;font-weight:700">£1,204.50</span></div>'
    : '<div class="statcard"><span class="l">Spent this month</span><span class="v">£1,204.50</span></div>'}
      <div class="card"><div class="muted">Biggest category</div><div>Groceries, £388.20</div></div></main>`,
  // Bug 6: dark-only invisible text
  '/statement': () => `${hd('Statement', true)}<main><div class="card"><div class="muted">December statement</div><div class="big">£612.05</div>
      <div class="due" style="${!F && dark() ? 'color:#1f2937' : ''}">Next payment due 14 March</div></div></main>`,
  // Bug 7: button under a fixed banner on small phones only
  '/checkout': () => `${hd('Checkout', true)}<div class="stage"><main><div class="card"><strong>Seabay city break</strong><div class="muted">3 nights · 2 travellers</div><div>£684.00</div></div></main>
      <button class="btn" id="confirm" style="${F ? 'position:static;margin:0 16px 120px;width:calc(100% - 32px)' : 'position:absolute;top:600px;left:16px;right:16px;width:auto'}">Confirm booking</button></div>
      <div class="banner" role="region" aria-label="Cookies"><span style="flex:1">We use cookies to keep you signed in.</span><button id="cookie-ok">OK</button></div>`,
  // Bug 8: loop (card never saved, back on the same screen)
  '/wallet': () => `${hd('Wallet', true)}<main>${db.cards.length ? db.cards.map((c) => `<div class="card">Card ending ${c}</div>`).join('') : '<p>No cards yet.</p>'}<button class="btn" data-href="/wallet/add">Add a payment card</button></main>`,
  '/wallet/add': () => `${hd('Add card', true)}<main><label class="f" for="cardno">Card number</label><input class="t" id="cardno" inputmode="numeric" placeholder="1234 5678 9012 3456">
      <button class="btn" id="savecard">Save card</button></main>`,
  // Bug 10: layout too high (title under the fixed header)
  '/trip': () => `${hd('Your trip', true)}<main style="${F ? '' : 'margin-top:-44px'}"><h2 style="margin:0 0 8px;font-size:22px">Trip summary</h2><div class="card">Northport to Seabay, Fri 14 March, 09:15</div><div class="card">Hotel Lumen, 3 nights</div></main>`,
  // Bug 11: clipped price
  '/plans': () => `${hd('Plans', true)}<main>${[['Monthly', '£119.00 / month'], ['Yearly', '£1,249.00 / year']].map(([n, p]) => `<div class="card plan"><h2>${n}</h2><span class="pill" style="${F ? '' : 'width:96px;overflow:hidden'}">${p}</span></div>`).join('')}</main>`,
  // Bug 12: dead button
  '/promo': () => `${hd('Promo code', true)}<main><label class="f" for="code">Promo code</label><input class="t" id="code" autocomplete="off"><button class="btn" id="apply">Apply code</button><p id="promo-msg">${db.promo ? `${esc(db.promo)} applied: 10% off` : ''}</p></main>`,
};

window.render = function () {
  timers.forEach(clearTimeout); timers = [];
  const v = views[location.pathname] || views['/'];
  document.getElementById('root').innerHTML = v();
  bind();
};
function bind() {
  const $ = (id) => document.getElementById(id);
  if ($('save')) $('save').onclick = () => {
    const v = $('phone').value.trim();
    db.phone = v; $('onfile').textContent = v;
    if (!F) later(1200, () => { db.phone = '07700 900456'; const o = $('onfile'); if (o) { o.textContent = db.phone; $('phone').value = db.phone; } }); // BUG 1: stale refetch overwrites
  };
  document.querySelectorAll('[data-vote]').forEach((b) => { b.onclick = () => { db.vote = b.dataset.vote; render(); }; });
  if ($('confirm')) $('confirm').onclick = () => { document.querySelector('main').innerHTML = '<h2>Booking confirmed</h2><p>Reference LX4Q9.</p>'; };
  if ($('cookie-ok')) $('cookie-ok').onclick = () => { if (F) document.querySelector('.banner').remove(); };
  if ($('savecard')) $('savecard').onclick = () => {
    const n = $('cardno').value.replace(/\D/g, '').slice(-4);
    if (F) db.cards.push(n); else db.card = n; // BUG 8: saved to the wrong field, wallet still empty
    go('/wallet');
  };
  const apply = F ? $('apply') : $('apply-code'); // BUG 12: handler bound to an id that does not exist
  if (apply) apply.onclick = () => { db.promo = $('code').value.trim().toUpperCase(); render(); };
}
render();
