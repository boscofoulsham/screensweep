// Planted-bug app for review round 5. window.FIXED switches every bug off.
const F = !!window.FIXED;
const $ = (s) => document.querySelector(s);
function go(p) { history.pushState({}, '', p); render(); }
window.addEventListener('popstate', render);
const hdr = (t, back) => '<div class="hdr">' + (back ? '<div role="button" tabindex="0" aria-label="Back" data-back class="iconbtn"><span>‹</span></div>' : '') + '<h1>' + t + '</h1></div>';
const tabs = (c) => '<div class="tabs">' + [['/feed', 'Home'], ['/orders', 'Orders'], ['/inbox', 'Inbox'], ['/settings', 'Settings']].map(([h, l]) => '<div class="tab" role="link" tabindex="0" data-href="' + h + '"' + (c === h ? ' aria-current="page"' : '') + '><span>' + l + '</span></div>').join('') + '</div>';
const S = { updates: false, delivery: '', placed: false, unread: 3 };
const ORD = Array.from({ length: 14 }, (_, i) => ({ id: 1001 + i, what: ['Oat milk ×2, bananas', 'Sourdough loaf', 'Coffee beans 1 kg', 'Washing-up liquid', 'Free-range eggs ×12', 'Basmati rice 2 kg', 'Tinned tomatoes ×4'][i % 7], total: (6 + (i * 3.17) % 30).toFixed(2) }));

const pages = {
  // B1: FAB over an inner scroll list with no bottom padding
  '/feed': () => hdr('Reorder') + '<div class="body"><div class="scroll"><div style="' + (F ? 'padding-bottom:96px' : '') + '">' + ORD.map((o) => '<div class="row" role="link" tabindex="0" data-href="/order/' + o.id + '"><div style="flex:1"><span class="b">Order ' + o.id + '</span><span class="muted">' + o.what + '</span></div><span class="b">£' + o.total + '</span></div>').join('') + '</div></div><div class="fab" role="button" tabindex="0" id="neworder"><span>New order</span></div></div>' + tabs('/feed'),
  // B2: carousel card with fixed height clips its price with large text; B14: tiny close button
  '/deals': () => hdr('Deals') + '<div class="body"><div class="scroll"><div style="padding:12px 0;gap:12px"><div class="note"><span style="flex:1">2 deals end today</span><div role="button" tabindex="0" aria-label="Dismiss" class="x" style="' + (F ? 'width:44px;height:44px' : 'width:18px;height:18px') + '"><span>×</span></div></div><div class="car">' + [['Family day pass with brunch for four', '£49'], ['Cinema tickets for two', '£9'], ['Bike service and check', '£35']].map(([t, p], i) => '<div class="deal" role="link" tabindex="0" data-href="/deals" style="' + (F ? 'min-height:150px' : 'height:150px') + '"><div class="band" style="background:' + ['#f59e0b', '#8b5cf6', '#10b981'][i] + '"></div><span class="b dt">' + t + '</span><span class="price">' + p + '</span></div>').join('') + '</div></div></div></div>' + tabs(''),
  // B3: list empties for 400 ms then comes back; B4: console.error key warning
  '/orders': () => { setTimeout(() => { const l = $('#olist'); if (!l || F) return; const keep = l.innerHTML; l.innerHTML = '<span class="muted" style="padding:16px">No orders yet</span>'; setTimeout(() => { if ($('#olist')) $('#olist').innerHTML = keep; }, 400); }, 500); if (!F) console.error('Warning: Each child in a list should have a unique "key" prop. Check the render method of `OrderList`.'); return hdr('Your orders') + '<div class="body"><div class="scroll"><div id="olist">' + ORD.slice(0, 6).map((o) => '<div class="row" role="link" tabindex="0" data-href="/order/' + o.id + '"><div style="flex:1"><span class="b">Order ' + o.id + '</span><span class="muted">' + o.what + '</span></div><span class="b">£' + o.total + '</span></div>').join('') + '</div></div></div>' + tabs('/orders'); },
  // B5: absolute save bar over the last field on small phones (container does not scroll)
  '/address': () => hdr('Delivery address', true) + '<div class="body"><div style="' + (F ? 'position:absolute;inset:0 0 76px 0;overflow-y:auto' : 'position:absolute;inset:0;overflow:hidden') + '"><div style="padding:16px;gap:6px">' + ['Full name', 'Address line 1', 'Address line 2 (optional)', 'Town or city', 'Delivery instructions', 'Postcode'].map((l, i) => '<label for="f' + i + '" class="b">' + l + '</label><input id="f' + i + '" style="margin-bottom:10px' + (i === 4 ? ';height:100px' : '') + '">').join('') + '</div></div><div class="savebar"><div class="btn" role="button" tabindex="0"><span>Save address</span></div></div></div>',
  // B6: toggle reverts after a stale fetch
  '/settings': () => hdr('Settings') + '<div class="body"><div class="scroll"><div><div class="row"><span style="flex:1" id="uplabel">Order updates: ' + (S.updates ? 'On' : 'Off') + '</span><div class="sw" role="switch" tabindex="0" aria-label="Order updates" aria-checked="' + S.updates + '" id="upsw"><div class="knob"></div></div></div><div class="row" role="link" tabindex="0" data-href="/address"><span style="flex:1">Delivery address</span><span class="muted">›</span></div></div></div></div>' + tabs('/settings'),
  // B7: closed sheet leaves an invisible backdrop over the page
  '/cart': () => hdr('Basket', true) + '<div class="body"><div class="scroll"><div style="padding:16px;gap:12px"><div style="flex-direction:row;justify-content:space-between"><span>Sourdough loaf</span><span>£4.20</span></div><div style="flex-direction:row;justify-content:space-between"><span>Coffee beans 1 kg</span><span>£18.00</span></div><span id="dlv" class="b">' + (S.delivery ? S.delivery : 'No delivery option chosen') + '</span><div class="ghost" role="button" tabindex="0" id="dopts"><span>Delivery options</span></div><span id="placed" class="b">' + (S.placed ? 'Order placed' : '') + '</span></div></div></div><div class="footer"><div class="btn" role="button" tabindex="0" id="checkout"><span>Checkout</span></div></div>',
  // B8: dead button; B10: badge over a long group name
  '/inbox': () => hdr('Inbox') + '<div class="body"><div class="scroll"><div><div style="padding:12px 16px;flex-direction:row;justify-content:space-between;align-items:center"><span id="unread">' + (S.unread ? S.unread + ' unread messages' : 'No unread messages') + '</span><div class="ghost" role="button" tabindex="0" id="mark-all"><span>Mark all as read</span></div></div>' + [['Wandsworth Community Garden Allotment Group', 'Compost delivery moved to Friday, bring your own bags and gloves', 3], ['Rota for the corner shop', 'Can anyone swap Sunday?', 0], ['Dinah', 'See you then', 0]].map(([n, m, u]) => '<div class="row" style="' + (F ? 'padding-right:52px' : '') + '"><div style="flex:1"><span class="b">' + n + '</span><span class="muted prev">' + m + '</span></div>' + (u && S.unread ? '<div class="badge"><span>' + u + '</span></div>' : '') + '</div>').join('') + '</div></div></div>' + tabs('/inbox'),
  // B11: dark-only low-contrast VAT line
  '/checkout': () => hdr('Checkout', true) + '<div class="body"><div class="scroll"><div style="padding:16px;gap:8px"><div style="flex-direction:row;justify-content:space-between"><span class="b">Total</span><span class="b">£49.00</span></div><span class="vat' + (F ? ' vatok' : '') + '">Includes VAT of £8.17</span><span class="muted">Pay with a saved card or Wallet Pay on the next screen.</span></div></div></div><div class="footer"><div class="btn" role="button" tabindex="0"><span>Pay £49.00</span></div></div>',
  // B12: fixed-height filter sheet runs off the bottom of small phones
  '/filters': () => hdr('Search') + '<div class="body"><div class="scroll"><div style="padding:16px"><span>Showing 48 results for “bread”</span></div></div></div><div class="backdrop"><div class="fsheet" role="dialog" aria-label="Filters" style="' + (F ? 'max-height:calc(100% - 40px);top:auto;bottom:0;overflow-y:auto' : 'top:30%') + '"><span class="b" style="font-size:18px">Filters</span>' + ['Vegan', 'Gluten free', 'Organic', 'On offer', 'Local producers', 'In stock today', 'Fairtrade', 'Under £5', 'Low sugar'].map((x) => '<div class="optrow" role="checkbox" aria-checked="false" tabindex="0"><span>' + x + '</span></div>').join('') + '<div class="btn" role="button" tabindex="0" id="apply"><span>Apply filters</span></div></div></div>',
  // B13: chip row that does not wrap or scroll
  '/help': () => hdr('Help') + '<div class="body"><div class="scroll"><div style="padding:16px;gap:12px"><span class="b">What do you need help with?</span><div class="chips" style="' + (F ? 'flex-wrap:wrap' : 'overflow:hidden') + '">' + ['Delivery', 'Returns & refunds', 'Payments', 'Account'].map((c) => '<div class="chip" role="button" tabindex="0"><span>' + c + '</span></div>').join('') + '</div><span class="muted">Most questions are answered within a day.</span></div></div></div>' + tabs(''),
  // B9: deep-linked order whose Back button goes nowhere
  '/order/': (id) => hdr('Order', false) + '<div class="body"><div class="scroll"><div style="padding:16px;gap:8px"><span class="b" style="font-size:20px">Order #' + id + '</span><span class="muted">Delivered on Tuesday</span><div class="ghost" role="button" tabindex="0" id="backorders"><span>Back to orders</span></div></div></div></div>',
  // B15: keyboard offset applied all the time pushes the heading above the screen
  '/promo': () => hdr('Promo code', true) + '<div class="body"><div class="scroll"><div style="padding:16px;gap:10px;' + (F ? '' : 'transform:translateY(-140px)') + '"><span class="b" style="font-size:20px">Enter a promo code</span><span class="muted">Codes are not case sensitive.</span><label for="pc" class="b">Promo code</label><input id="pc"><div class="btn" role="button" tabindex="0"><span>Apply</span></div></div></div></div>',
};

function render() {
  const p = location.pathname;
  const R = $('#root');
  const m = p.match(/^\/order\/(\d+)$/);
  R.innerHTML = m ? pages['/order/'](m[1]) : (pages[p] || pages['/feed'])();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-href]');
  if (a) { go(a.dataset.href); return; }
  if (e.target.closest('[data-back]')) { history.length > 1 ? history.back() : go('/feed'); return; }
  if (e.target.closest('#upsw')) {
    S.updates = !S.updates; render();
    if (!F) setTimeout(() => { S.updates = false; if (location.pathname === '/settings') render(); }, 900);
    return;
  }
  if (e.target.closest('#dopts')) {
    const b = document.createElement('div'); b.className = 'backdrop'; b.id = 'dsheet';
    b.innerHTML = '<div class="sheet" role="dialog" aria-label="Delivery options"><span class="b">Choose delivery</span><div class="ghost" role="button" tabindex="0" data-d="Standard delivery: £3.49"><span>Standard (2–3 days)</span></div><div class="ghost" role="button" tabindex="0" data-d="Next-day delivery: £5.99"><span>Next day</span></div></div>';
    $('#root').appendChild(b);
    b.addEventListener('click', (ev) => {
      const d = ev.target.closest('[data-d]'); if (!d) return;
      S.delivery = d.dataset.d; $('#dlv').textContent = S.delivery;
      if (F) b.remove(); else { b.style.opacity = '0'; b.querySelector('.sheet').style.display = 'none'; }
    });
    return;
  }
  if (e.target.closest('#checkout')) { S.placed = true; $('#placed').textContent = 'Order placed'; return; }
  if (e.target.closest(F ? '#mark-all' : '#markAll')) { S.unread = 0; render(); return; }
  if (e.target.closest('#backorders')) { go(F ? '/orders' : location.pathname); return; }
});
render();
