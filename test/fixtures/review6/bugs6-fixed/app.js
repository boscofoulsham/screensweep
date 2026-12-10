// Reviewer round 6 planted-bug app. window.FIXED = true gives the fixed copy.
const FIXED = !!window.FIXED;
const tabs=(cur)=>`<div class="tabs">${[['/','Home'],['/orders','Orders'],['/wallet','Wallet'],['/settings','Settings']].map(([h,l])=>`<a class="tab" href="${h}" data-go="${h}" ${cur===h?'aria-current="page"':''}><span>${l}</span></a>`).join('')}</div>`;
const hdr=(t,back)=>`<div class="hdr">${back?`<div class="icon" role="button" aria-label="Back" data-back="${back}" tabindex="0"><span>&#8592;</span></div>`:''}<span class="title">${t}</span></div>`;
// P14: promo banner that appears then disappears on load.
App.on('/',(root)=>{
  root.innerHTML=`${hdr('Larder')}<div class="body"><div class="scroll"><div class="pad" id="home"><span class="h2">Good evening</span>
   <span class="muted">Your weekly box arrives on Thursday.</span>
   ${['Spiced lentil soup','Herb roast squash','Miso noodle bowl','Lemon barley salad'].map(x=>`<div class="card"><span style="font-weight:700">${x}</span><span class="muted small">Serves 2 · 25 minutes</span></div>`).join('')}</div></div></div>${tabs('/')}`;
  if(!FIXED){App.later(()=>{document.getElementById('home').insertAdjacentHTML('afterbegin','<div class="card" id="promo"><span style="font-weight:700">Free delivery this weekend</span></div>');},300);
    App.later(()=>{document.getElementById('promo')?.remove();},700);}
  else document.getElementById('home').insertAdjacentHTML('afterbegin','<div class="card" id="promo"><span style="font-weight:700">Free delivery this weekend</span></div>');
});
// P9: Orders redirects straight back home.
App.on('/orders',(root)=>{
  if(!FIXED){App.go('/',true);return;}
  root.innerHTML=`${hdr('Orders')}<div class="body"><div class="pad"><span class="h2">Order history</span><span>Box 31 · delivered 26 Nov</span></div></div>${tabs('/orders')}`;
});
// P15: negative left margin pushes the balance off the left edge.
App.on('/wallet',(root)=>{
  root.innerHTML=`${hdr('Wallet')}<div class="body"><div class="pad"><span class="muted">Balance</span><span style="font-size:34px;line-height:40px;font-weight:800;${FIXED?'':'margin-left:-44px'}">£1,240.50</span><span class="muted small">Top up from your linked card</span></div></div>${tabs('/wallet')}`;
});
// P3: Help pill placed with top instead of bottom, sitting on the Location switch.
App.on('/settings',(root)=>{
  root.innerHTML=`${hdr('Settings')}<div class="body"><div class="pad" style="gap:0;padding-top:8px">${['Location','Order updates','Recipe tips','Weekly digest'].map((x,i)=>`<div class="row" style="padding:8px 0"><span class="grow">${x}</span><div class="sw" role="switch" aria-checked="${i%2===0}" aria-label="${x}" tabindex="0"><i></i></div></div>`).join('')}</div>
   <div class="btn" role="button" tabindex="0" style="position:absolute;right:16px;${FIXED?'bottom:16px':'top:6px'};width:76px;padding:0"><span>Help</span></div></div>${tabs('/settings')}`;
  root.querySelectorAll('[role=switch]').forEach(s=>s.onclick=()=>s.setAttribute('aria-checked',s.getAttribute('aria-checked')!=='true'));
});
// P1: fixed-width pill clips its label mid-word.
App.on('/pill',(root)=>{
  root.innerHTML=`${hdr('Spiced lentil soup','/')}<div class="body"><div class="pad"><span>Red lentils, cumin, smoked paprika and a squeeze of lemon. Ready in 25 minutes.</span>
   <div style="flex-direction:row;gap:12px;align-items:center"><span class="h2 grow">£6.50</span><div class="btn" role="button" tabindex="0" style="${FIXED?'':'width:92px;white-space:nowrap;overflow:hidden;justify-content:flex-start'}"><span style="${FIXED?'':'white-space:nowrap'}">Add to basket</span></div></div></div></div>`;
});
// P2: text in a row inside a clipping card does not shrink (no minWidth: 0 / flexShrink: 1).
App.on('/product',(root)=>{
  const items=['Thermoregulating throw','Hand-thrown mug','Beeswax wraps','Linen tea towel'];
  root.innerHTML=`${hdr('Home goods','/')}<div class="body"><div class="scroll"><div class="pad" style="flex-direction:row;flex-wrap:wrap;gap:12px">${items.map(x=>`<div class="card" style="width:calc(50% - 6px)"><div style="flex-direction:row;gap:8px;align-items:center"><div style="width:28px;height:28px;border-radius:14px;background:#7aa58a"></div><span style="font-weight:700;${FIXED?'min-width:0;flex-shrink:1':'flex-shrink:0'}">${x}</span></div><span class="muted small">£18</span></div>`).join('')}</div></div></div>`;
});
// P4: checkout sheet anchored 150px below the bottom of the screen.
App.on('/checkout',(root)=>{
  root.innerHTML=`${hdr('Checkout','/')}<div class="body"><div class="pad"><span>Review your box before you pay.</span></div>
   <div class="sheet" style="position:absolute;left:0;right:0;bottom:${FIXED?'0':'-150px'}"><div class="handle"></div><span class="h2">Order summary</span>
   ${[['Weekly box','£34.00'],['Delivery','£0.00'],['Voucher','−£5.00']].map(([a,b])=>`<div class="row" style="padding:8px 0"><span class="grow">${a}</span><span>${b}</span></div>`).join('')}
   <div class="row" style="padding:8px 0"><span class="grow" style="font-weight:700">Total</span><span style="font-weight:700">£29.00</span></div>
   <div class="btn" role="button" tabindex="0"><span>Place order</span></div></div></div>`;
});
// P5: a dialog with long content and no maxHeight or scroll.
App.on('/terms',(root)=>{
  root.innerHTML=`${hdr('Terms','/')}<div class="body"><div class="pad"><span>Please accept the updated terms.</span></div></div>
   <div class="backdrop"></div><div role="dialog" aria-label="Updated terms" class="sheet" style="position:fixed;left:16px;right:16px;top:64px;border-radius:16px;z-index:31;${FIXED?'bottom:24px':''}">
   <span class="h2">Updated terms</span><div style="gap:8px;${FIXED?'flex:1 1 0%;overflow-y:auto':''}">${Array.from({length:10},(_,i)=>`<span>${i+1}. You can skip or pause a weekly box until midnight on the Monday before delivery. Boxes paused after that are charged.</span>`).join('')}</div>
   <div class="btn" role="button" tabindex="0"><span>Accept terms</span></div></div>`;
});
// P6: Apply has no working handler.
App.on('/filters',(root)=>{
  root.innerHTML=`${hdr('Filters','/')}<div class="body"><div class="pad"><div style="flex-direction:row;flex-wrap:wrap;gap:8px">${['Vegan','Quick','Spicy','Family'].map(c=>`<div class="chip" role="button" tabindex="0" aria-selected="false" style="height:44px"><span>${c}</span></div>`).join('')}</div>
   <div class="btn" role="button" tabindex="0" id="apply"><span>Apply</span></div><span id="res" class="muted">Showing 24 results</span></div></div>`;
  root.querySelectorAll('.chip').forEach(c=>c.onclick=()=>c.setAttribute('aria-selected',c.getAttribute('aria-selected')!=='true'));
  const b=document.getElementById(FIXED?'apply':'aply'); if(b) b.onclick=()=>{document.getElementById('res').textContent='Showing 3 results';};
});
// P7: the saved name is written under one key and read from another, so a reload shows the old name.
App.on('/profile',(root)=>{
  const name=localStorage.getItem('nickname')||'Robin Ashdown';
  root.innerHTML=`${hdr('Profile','/')}<div class="body"><div class="pad"><span class="h2" id="hi">Hi, ${name}</span><label for="nn">Display name</label><input id="nn" value="${name}"><div class="btn" role="button" tabindex="0" id="save"><span>Save</span></div><span id="st" class="muted"></span></div></div>`;
  document.getElementById('save').onclick=()=>{const v=document.getElementById('nn').value.trim();localStorage.setItem(FIXED?'nickname':'nick_name',v);document.getElementById('hi').textContent=`Hi, ${v}`;document.getElementById('st').textContent='Saved';};
});
// P8: basket summary flashes "empty" while a refetch runs.
App.on('/basket',(root)=>{
  root.innerHTML=`${hdr('Basket','/')}<div class="body"><div class="pad"><span class="h2" id="sum">2 items · £31.00</span><div class="btn" role="button" tabindex="0"><span>Go to checkout</span></div></div></div>`;
  if(!FIXED){App.later(()=>{document.getElementById('sum').textContent='Your basket is empty';},300);App.later(()=>{document.getElementById('sum').textContent='2 items · £31.00';},650);}
});
// P10: the toast's "show" class never matches the CSS, so it stays parked below the screen.
App.on('/share',(root)=>{
  root.innerHTML=`${hdr('Invite friends','/')}<div class="body"><div class="pad"><span>Give friends £10 off their first box.</span><span class="h2">LARDER-7Q2K</span><div class="btn" role="button" tabindex="0" id="copy"><span>Copy invite code</span></div></div></div>
   <style>.slide{position:fixed;left:16px;right:16px;bottom:16px;transform:translateY(160px);transition:transform .2s;z-index:40;background:#1f2421;color:#f4f6f4;border-radius:12px;padding:14px 16px}.slide.is-visible{transform:translateY(0)}</style>
   <div class="slide" role="status" id="tst"></div>`;
  document.getElementById('copy').onclick=()=>{const t=document.getElementById('tst');t.textContent='Invite code copied';t.classList.add(FIXED?'is-visible':'visible');App.later(()=>{t.classList.remove('is-visible','visible');t.textContent='';},2500);};
});
// P11: a negative top margin slides the first story under the sticky header inside the scroll view.
App.on('/news',(root)=>{
  root.innerHTML=`${hdr('News','/')}<div class="body"><div class="scroll"><div style="position:sticky;top:0;z-index:2;height:48px;background:var(--bg);justify-content:center;padding:0 16px;border-bottom:1px solid var(--line)"><span class="h2">Top stories</span></div>
   <div style="${FIXED?'':'margin-top:-48px'}">${['Allotment society opens waiting list','New bakery stall at the Thursday market','Cycle path resurfacing starts Monday','Library extends weekend hours','Winter coat collection this Saturday','Community fridge restocked daily'].map(x=>`<div class="row"><span class="grow" style="font-weight:600">${x}</span></div>`).join('')}</div></div></div>`;
});
// P12: a keyboard offset meant for native is applied on the web as soon as a field is typed in.
App.on('/signup',(root)=>{
  root.innerHTML=`${hdr('Sign up','/')}<div class="body"><div class="scroll"><div class="pad" id="form" style="transition:none"><span class="h2">Create account</span>
   <label for="nm">Name</label><input id="nm" placeholder="Your name"><label for="em">Email</label><input id="em" placeholder="you@example.com"><label for="pw">Password</label><input id="pw" type="password" placeholder="At least 8 characters">
   <div class="btn" role="button" tabindex="0"><span>Create account</span></div></div></div></div>`;
  document.getElementById('em').addEventListener('input',()=>{if(!FIXED)document.getElementById('form').style.transform='translateY(-200px)';});
});
// P13: tab labels in fixed-height boxes lose their second line with large text.
App.on('/places',(root)=>{
  root.innerHTML=`${hdr('Places')}<div class="body"><div class="pad"><span>Pick-up points near you.</span></div></div>
   <div class="tabs">${['Map','Saved places','Recent orders','Account'].map((l,i)=>`<a class="tab" href="#" ${i===1?'aria-current="page"':''} style="padding:0 4px"><div style="${FIXED?'':'height:16px;overflow:hidden'}"><span style="text-align:center">${l}</span></div></a>`).join('')}</div>`;
});
// P16: the "Route saved" snackbar never goes away and sits on the Start button.
App.on('/route',(root)=>{
  root.innerHTML=`${hdr('Route','/')}<div class="body"><div class="pad"><span class="h2">Test Lane to Kiln Yard</span><span class="muted">12 minutes by bike</span><div class="ghost" role="button" tabindex="0" id="save"><span>Save route</span></div><span id="nav" class="h2"></span></div>
   <div class="btn" role="button" tabindex="0" id="start" style="position:absolute;left:16px;right:16px;bottom:16px"><span>Start navigation</span></div></div>`;
  document.getElementById('start').onclick=()=>{document.getElementById('nav').textContent='Navigating to Kiln Yard';};
  document.getElementById('save').onclick=()=>{const t=document.createElement('div');t.className='toast';t.setAttribute('role','status');t.style.bottom='12px';t.innerHTML='<span class="grow">Route saved</span><div class="act" role="button" tabindex="0"><span>Undo</span></div>';
    t.querySelector('.act').onclick=()=>t.remove();document.getElementById('root').appendChild(t);if(FIXED)App.later(()=>t.remove(),3000);};
});
App.render();
