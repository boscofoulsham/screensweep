const state = { seg: 'accounts', show: false, frozen: false, amount: '', payee: 'Ana Ribeiro', note: '', err: '', limit: 500 };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tabs = (cur) => `<nav class="tabs" aria-label="Main">
  <button data-href="/" ${cur === '/' ? 'aria-current="page"' : ''}>Home</button>
  <button data-href="/transactions" ${cur === '/transactions' ? 'aria-current="page"' : ''}>Activity</button>
  <button data-href="/transfer" ${cur === '/transfer' ? 'aria-current="page"' : ''}>Pay</button>
  <button data-href="/card" ${cur === '/card' ? 'aria-current="page"' : ''}>Card</button>
</nav>`;
const bar = (title, back) => `<header class="bar">${back ? '<button class="iconbtn" data-back aria-label="Back">‹</button>' : '<span style="width:8px"></span>'}<h1>${esc(title)}</h1><button class="iconbtn" aria-label="Notifications">🔔</button></header>`;

const accounts = [
  { name: 'Everyday account', mask: '•••• 4821', bal: '£2,481.20' },
  { name: 'Bills pot', mask: '•••• 7730', bal: '£612.05' },
  { name: 'Rainy day saver', mask: '•••• 1094', bal: '£8,950.00' },
];
const txs = [
  ['Today', [['TS', 'Corner Shop, Example Street', 'Groceries', '−£14.62'], ['AR', 'Ana Ribeiro', 'Transfer · Rent share', '+£450.00'], ['TF', 'Metro Travel', 'Transport', '−£2.80']]],
  ['Yesterday', [['PR', 'Bean & Crumb', 'Eating out', '−£6.45'], ['SP', 'Tunebox', 'Subscriptions', '−£11.99'], ['BT', 'Linkline Net', 'Bills', '−£32.00']]],
  ['Monday 1 December', [['WS', 'Greenacre Grocers', 'Groceries', '−£48.10'], ['AM', 'Shopfront Market', 'Shopping', '−£23.99'], ['GY', 'Fitbay Gym', 'Health', '−£24.99'], ['SA', 'Salary · Northwind Ltd', 'Income', '+£2,840.00']]],
  ['Sunday 30 November', [['DL', 'Dishdash', 'Eating out', '−£21.40'], ['OC', 'Kestrel Energy', 'Bills', '−£86.00']]],
];

function home() {
  const list = state.seg === 'accounts'
    ? accounts.map((a) => `<div class="acct"><div class="row"><span class="name">${a.name}</span><span class="mask">${a.mask}</span></div>
        <div class="bal" aria-label="Balance">${state.show ? a.bal : '£••••••'}</div></div>`).join('')
    : `<div class="acct"><div class="row"><span class="name">Virtual card</span><span class="mask">•••• 5512</span></div><div class="mask">Expires 09/29</div></div>
       <div class="acct"><div class="row"><span class="name">Debit card</span><span class="mask">•••• 0047</span></div><div class="mask">${state.frozen ? 'Frozen' : 'Active'}</div></div>`;
  return `${bar('Good evening, Priya')}<main>
    <div class="seg" role="tablist" aria-label="View">
      <button role="tab" aria-selected="${state.seg === 'accounts'}" id="seg-acc">Accounts</button>
      <button role="tab" aria-selected="${state.seg === 'cards'}" id="seg-cards">Cards</button>
    </div>
    <button class="eye" id="eye" aria-pressed="${state.show}">${state.show ? '🙈 Hide balances' : '👁 Show balances'}</button>
    <div class="cards">${list}</div>
    <div class="actions">
      <button data-href="/transfer"><span class="ic">↗</span>Send</button>
      <button><span class="ic">↙</span>Request</button>
      <button data-href="/statements"><span class="ic">≣</span>Statements</button>
      <button data-href="/card"><span class="ic">▭</span>Card</button>
    </div>
    <h2>Recent</h2>
    <div class="txlist">${txs[0][1].map(row).join('')}</div>
  </main>${tabs('/')}`;
}
function row([ini, m, c, a], i, open) {
  return `<div class="swipe ${open ? 'open' : ''}"><div class="acts"><button class="refund">Refund</button><button class="report">Report</button></div>
    <div class="front"><span class="avatar" aria-hidden="true">${ini}</span><div class="tx"><div class="m">${esc(m)}</div><div class="c">${c}</div></div>
    <span class="amt ${a.startsWith('+') ? 'pos' : 'neg'}">${a}</span></div></div>`;
}
function transactions() {
  let n = 0;
  return `${bar('Activity')}<main>
    <input class="t" type="search" placeholder="Search transactions" aria-label="Search transactions">
    ${txs.map(([d, rows]) => `<div class="datehdr">${d}</div><div class="txlist">${rows.map((r) => row(r, n, n++ === 1)).join('')}</div>`).join('')}
  </main>${tabs('/transactions')}`;
}
function transfer() {
  return `${bar('Send money', true)}<main>
    <label class="f" for="amt">Amount</label>
    <div class="money ${state.err ? 'bad' : ''}"><span>£</span><input id="amt" inputmode="decimal" placeholder="0.00" value="${esc(state.amount)}" aria-invalid="${!!state.err}" aria-describedby="amt-err"></div>
    ${state.err ? `<div class="err" id="amt-err">${state.err}</div>` : ''}
    <label class="f" for="payee">To</label>
    <select class="t" id="payee"><option>Ana Ribeiro</option><option>Tom Okafor</option><option>Landlord · K. Shah</option></select>
    <label class="f" for="note">Reference (optional)</label>
    <input class="t" id="note" placeholder="e.g. Rent share" value="${esc(state.note)}">
    <button class="primary" id="cont">Continue</button>
  </main>${tabs('/transfer')}`;
}
function review() {
  return `${bar('Review transfer', true)}<main>
    <div class="sumrow"><span>To</span><span>${esc(state.payee)}</span></div>
    <div class="sumrow"><span>Amount</span><span>£${esc(state.amount)}</span></div>
    <div class="sumrow"><span>From</span><span>Everyday account •••• 4821</span></div>
    <div class="sumrow"><span>Arrives</span><span>Within 2 hours</span></div>
    <button class="primary" id="send">Send £${esc(state.amount)}</button>
    <button class="secondary" data-back>Edit</button>
  </main>`;
}
function card() {
  return `${bar('Card')}<main>
    <div class="plastic ${state.frozen ? 'frozen' : ''}"><div class="row"><span>Ledgerly debit</span><span>${state.frozen ? 'Frozen' : 'Debit'}</span></div>
      <div class="num">•••• •••• •••• 0047</div><div class="row"><span>P SHARMA</span><span>09/29</span></div></div>
    ${state.frozen ? '<div class="banner" role="status">Card frozen. Payments will be declined until you unfreeze it.</div>' : ''}
    <div class="switchrow"><span id="frz">Freeze card</span><button class="switch" role="switch" aria-labelledby="frz" aria-checked="${state.frozen}" id="freeze"></button></div>
    <div class="switchrow"><span id="onl">Online payments</span><button class="switch" role="switch" aria-labelledby="onl" aria-checked="true"></button></div>
    <div class="switchrow"><span id="ctl">Contactless</span><button class="switch" role="switch" aria-labelledby="ctl" aria-checked="true"></button></div>
    <label class="f" for="lim">Daily spending limit: £<span id="limv">${state.limit}</span></label>
    <input type="range" id="lim" min="50" max="2000" step="50" value="${state.limit}">
  </main>${tabs('/card')}`;
}
function statements() {
  return `${bar('Statements', true)}<main>
    ${['November 2026', 'October 2026', 'September 2026'].map((m, i) => `<details ${i === 0 ? 'open' : ''}><summary>${m}</summary><p>Opening balance £1,902.11 · Closing balance £2,481.20. PDF, 3 pages.</p></details>`).join('')}
  </main>`;
}

window.render = function () {
  const p = location.pathname;
  const root = document.getElementById('root');
  root.innerHTML = p === '/transactions' ? transactions() : p === '/transfer' ? transfer() : p === '/transfer/review' ? review()
    : p === '/card' ? card() : p === '/statements' ? statements() : home();
  bind();
};
function bind() {
  const $ = (id) => document.getElementById(id);
  if ($('seg-acc')) { $('seg-acc').onclick = () => { state.seg = 'accounts'; render(); }; $('seg-cards').onclick = () => { state.seg = 'cards'; render(); }; }
  if ($('eye')) $('eye').onclick = () => { state.show = !state.show; render(); };
  if ($('cont')) $('cont').onclick = () => {
    state.amount = $('amt').value.trim(); state.note = $('note').value; state.payee = $('payee').value;
    if (!state.amount) { state.err = 'Enter an amount'; render(); return; }
    if (!/^\d+(\.\d{1,2})?$/.test(state.amount)) { state.err = 'Enter an amount in pounds, like 25.50'; render(); return; }
    state.err = ''; go('/transfer/review');
  };
  if ($('freeze')) $('freeze').onclick = () => { state.frozen = !state.frozen; render(); };
  if ($('lim')) $('lim').oninput = (e) => { state.limit = e.target.value; $('limv').textContent = state.limit; };
  if ($('send')) $('send').onclick = () => { document.querySelector('main').innerHTML = `<p style="font-size:20px;font-weight:600">Sent £${esc(state.amount)} to ${esc(state.payee)}</p><button class="primary" data-href="/">Done</button>`; };
}
render();
