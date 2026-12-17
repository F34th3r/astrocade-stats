/*
 * Astro Menu v1 — the locked part of Astro Tokens.
 * Runs on David's address inside every connected game. The game cannot read this page or press
 * its buttons; it can only send the requests listed in PROTOCOL below. The session token, the
 * balance and the prices stay here and on the server.
 *
 * PROTOCOL v1 (window.postMessage, every message is { astro: 1, type, ... })
 *   game -> menu: hello {game, astrocadeGameId, userId, realScore, helper}
 *   menu -> game (also): products {list: [{id, name, kind, price, owned}]} after the player is verified
 *                 proof-written {id, ok, rank}      active      milestone {id}
 *                 open {what: 'profile'}            buy {id, req}       claim {purchaseId}
 *   menu -> game: layout {mode: 'pill'|'full'}      write-proof {id, score}
 *                 ready {verified, name, avatar, passes, unclaimed, reason}
 *                 purchase {req, status: 'bought'|'cancelled'|'failed', purchaseId, product, test, reason}
 *                 passes {list}      earned {amount, reason}      health {raf, vis} every 2 s
 *                 profile {accountId, username, avatar, inventory, creator}     avatar-saved {req, ok, reason, avatar}
 *   game -> menu (added): buy-item {id, req} (Astro Plaza only)   save-avatar {req, avatar} (Astro Plaza only)
 *                 open {what: 'profile'|'history'|'games'|'creator'}
 */
(function () {
  'use strict';
  var SUPA = 'https://sluiayafuftcftoqjcka.supabase.co';
  var KEY = 'sb_publishable_JGCKn14Bt03Vbj7MMLr5Hw_Oy0R-B0w';
  var VERSION = 1, HOLD_MS = 1000, MIN_SHOW_MS = 600;

  var parentWin = window.parent;
  var S = { hello: null, session: null, verified: false, state: null, lastActive: 0, busy: false, shownAt: 0 };
  var $ = function (id) { return document.getElementById(id); };

  // ---------- talking to the game ----------
  function send(type, data) {
    var m = { astro: VERSION, type: type };
    for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) m[k] = data[k];
    parentWin.postMessage(m, '*'); // the game's address is opaque ("null"); nothing secret is ever sent
  }
  var waiters = {};
  function waitFor(type, id, ms) {
    return new Promise(function (resolve) {
      var key = type + ':' + id;
      var t = setTimeout(function () { delete waiters[key]; resolve(null); }, ms);
      waiters[key] = function (m) { clearTimeout(t); delete waiters[key]; resolve(m); };
    });
  }
  // Health report every 2 s: how many frames this page drew. 0 while visible means the browser is not
  // drawing the menu (seen once on Astrocade); the helper can then rebuild the frame.
  var rafN = 0, healthOn = false;
  function countFrame() { rafN++; requestAnimationFrame(countFrame); }
  function startHealth() {
    if (healthOn) return; healthOn = true;
    requestAnimationFrame(countFrame);
    setInterval(function () { send('health', { raf: rafN, vis: document.visibilityState }); rafN = 0; }, 2000);
  }
  var str = function (v, max) { return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null; };
  var int = function (v) { return typeof v === 'number' && isFinite(v) ? Math.floor(v) : null; };

  window.addEventListener('message', function (e) {
    if (e.source !== parentWin) return;                 // only the game that holds this frame
    var m = e.data;
    if (!m || typeof m !== 'object' || m.astro !== VERSION || typeof m.type !== 'string') return;
    switch (m.type) {
      case 'hello':
        if (S.hello) return;                            // the first hello decides; later ones are ignored
        var game = str(m.game, 40), agid = str(m.astrocadeGameId, 80), uid = str(m.userId, 80);
        if (!game || !/^[a-z0-9-]{2,40}$/.test(game) || !agid || !uid || !/^[A-Za-z0-9_-]{3,80}$/.test(uid)) return;
        S.hello = { game: game, agid: agid, uid: uid, real: Math.max(0, int(m.realScore) || 0) };
        var z = typeof m.uiScale === 'number' && m.uiScale >= 0.8 && m.uiScale <= 3 ? m.uiScale : 1;
        document.documentElement.style.zoom = String(z);   // match the game's pixel size
        startHealth();
        start();
        break;
      case 'proof-written':
        var w = waiters['proof-written:' + m.id]; if (w) w(m);
        break;
      case 'active':
        S.lastActive = Date.now();
        break;
      case 'milestone':
        if (S.verified && str(m.id, 40)) milestone(m.id);
        break;
      case 'open':
        if (m.what === 'profile' || m.what === 'history' || m.what === 'games' || m.what === 'creator') openProfile(m.what);
        break;
      case 'buy-item':
        var rq = str(m.req, 64);
        if (!rq) return;
        if (!str(m.id, 40) || !/^[a-z0-9_-]{2,40}$/.test(m.id)) return send('purchase', { req: rq, status: 'failed', reason: 'bad_item' });
        openBuy(m.id, rq, true);
        break;
      case 'save-avatar':
        var ra = str(m.req, 64);
        if (!ra || !m.avatar || typeof m.avatar !== 'object') return;
        saveAvatar(ra, m.avatar);
        break;
      case 'buy':
        var req = str(m.req, 64);
        if (!req) return;
        if (!str(m.id, 40) || !/^[a-z0-9_-]{2,40}$/.test(m.id)) return send('purchase', { req: req, status: 'failed', reason: 'bad_product' });
        openBuy(m.id, req);
        break;
      case 'claim':
        var pid = int(m.purchaseId);
        if (S.verified && pid) rpc('astro_claim_purchase', { p_purchase: pid }).catch(function () {});
        break;
    }
  });

  // ---------- server ----------
  function headers() {
    var h = { apikey: KEY, 'Content-Type': 'application/json' };
    if (S.session) h['x-astro-session'] = S.session;
    return h;
  }
  function rpc(fn, args) {
    return fetch(SUPA + '/rest/v1/rpc/' + fn, { method: 'POST', headers: headers(), body: JSON.stringify(args || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j && j.message) || ('http_' + r.status)); return j; }); });
  }
  function verify(body) {
    return fetch(SUPA + '/functions/v1/astro-verify', { method: 'POST', headers: headers(), body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { j.__status = r.status; return j; }); });
  }

  // ---------- start: session, proof, state ----------
  function start() {
    document.body.classList.add('verifying');
    send('layout', { mode: 'pill' });
    rpc('astro_session_start', { p_game: S.hello.game })
      .then(function (s) { S.session = s.session; return rpc('astro_init', { p_game: S.hello.game }); })
      .then(function (st) { return st.verified ? st : prove(0, 0); })
      .then(function (st) { ready(st); })
      .catch(function (e) { failed(String(e && e.message || e)); });
  }
  function prove(tries, minScore) {
    var h = S.hello;
    return verify({ action: 'proof_start', astrocadeUserId: h.uid, astrocadeGameId: h.agid, realScore: h.real, minScore: minScore })
      .then(function (c) {
        if (!c.challengeId) throw new Error(c.error || 'proof_failed');
        var id = String(c.challengeId);
        send('write-proof', { id: id, score: c.score });
        return waitFor('proof-written', id, 20000).then(function (w) {
          if (!w || !w.ok) throw new Error('game_did_not_write');
          var rank = int(w.rank);
          return verify({ action: 'proof_finish', challengeId: id, rankHint: rank && rank > 0 ? rank : undefined });
        });
      })
      .then(function (f) {
        if (f.__status === 409 && f.error === 'retry' && tries < 2) return prove(tries + 1, Number(f.minScore) || 0);
        if (!f.ok) throw new Error(f.error || f.reason || 'proof_failed');
        return rpc('astro_init', { p_game: h.game });
      });
  }
  function ready(st) {
    S.state = st; S.verified = !!st.verified;
    document.body.classList.remove('verifying');
    drawPill();
    send('ready', { verified: S.verified, name: st.username || null, avatar: st.avatar || null,
      passes: st.passes || [], unclaimed: st.unclaimed || [], reviewMode: !!st.review_mode });
    if (S.verified) { sendProfile(); sendProducts(); setInterval(tick, 60000); }
  }
  // Prices for the game's own shop. The buy sheet still shows the server's price, and only that one is charged.
  function sendProducts() {
    if (!S.hello) return;
    rpc('astro_products', { p_game: S.hello.game }).then(function (list) {
      send('products', { list: (Array.isArray(list) ? list : []).slice(0, 50).map(function (p) {
        return { id: str(p.id, 40), name: str(p.name, 60), kind: str(p.kind, 10), price: int(p.price) || 0, owned: !!p.owned };
      }) });
    }).catch(function () {});
  }
  function failed(reason) {
    document.body.classList.remove('verifying');
    S.verified = false;
    $('pill-name').textContent = 'Astro';
    $('pill-bal').textContent = 'Retry';
    send('ready', { verified: false, reason: reason });
  }

  // ---------- earning ----------
  function tick() {
    if (!S.verified || Date.now() - S.lastActive > 45000) return;
    rpc('astro_playtime_tick', { p_game: S.hello.game }).then(function (r) {
      if (r && r.amount > 0) { setBalance(r.balance); send('earned', { amount: r.amount, reason: 'playtime' }); }
    }).catch(function () {});
  }
  function milestone(id) {
    rpc('astro_claim_milestone', { p_game: S.hello.game, p_milestone: id }).then(function (r) {
      if (r && r.amount > 0) { setBalance(r.balance); toast('+' + r.amount + ' milestone'); send('earned', { amount: r.amount, reason: 'milestone' }); }
    }).catch(function () {});
  }
  function claimDaily() {
    var b = $('daily-btn'); b.disabled = true;
    rpc('astro_claim_daily', { p_game: S.hello.game }).then(function (r) {
      if (r && r.ok) {
        setBalance(r.balance); S.state.daily_ready = false; S.state.daily_streak = r.streak;
        toast('+' + r.amount + ' daily reward'); send('earned', { amount: r.amount, reason: 'daily' });
      }
      drawProfile();
    }).catch(function () { b.disabled = false; });
  }

  // ---------- drawing ----------
  function initial(name) { return (name || 'A').trim().charAt(0).toUpperCase() || 'A'; }
  function headColor(av) {
    var c = av && av.colors && av.colors.head;
    return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#e8b98d';
  }
  function paintHead(el, st) { el.textContent = initial(st.username); el.style.background = headColor(st.avatar); }
  function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }
  function setBalance(b) {
    if (typeof b !== 'number') return;
    S.state.balance = b;
    var el = $('pill-bal'); el.textContent = fmt(b);
    el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse');
    if (!$('profile').hidden) $('prof-bal').textContent = fmt(b);
  }
  function drawPill() {
    var st = S.state || {};
    if (!S.verified) { $('pill-name').textContent = 'Astro'; $('pill-bal').textContent = 'Retry'; return; }
    $('pill-name').textContent = st.username || 'Player';
    $('pill-bal').textContent = fmt(st.balance);
    paintHead($('pill-head'), st);
    $('pill-dot').hidden = !!st.review_mode || !st.daily_ready;
  }
  function drawProfile() {
    var st = S.state;
    $('prof-head').textContent = initial(st.username); $('prof-head').style.background = headColor(st.avatar);
    $('sheet-title').textContent = st.username || 'Player';
    $('prof-bal').textContent = fmt(st.balance);
    var s = $('streak'); s.textContent = '';
    for (var i = 1; i <= 6; i++) { var d = document.createElement('i'); if (i <= Math.min(6, st.daily_streak || 0)) d.className = 'on'; s.appendChild(d); }
    var b = $('daily-btn'), rev = !!st.review_mode;   // review mode: testers earn nothing here
    b.disabled = rev || !st.daily_ready; b.textContent = rev ? 'Off in review' : st.daily_ready ? 'Claim' : 'Claimed';
    $('pill-dot').hidden = rev || !st.daily_ready;
  }
  var toastTimer;
  function toast(text) {
    var t = $('toast'); t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  // ---------- full screen ----------
  function openFull(which) {
    document.body.className = 'full-mode';
    send('layout', { mode: 'full' });
    ['profile', 'buy', 'result', 'history', 'games', 'creator'].forEach(function (k) { $(k).hidden = k !== which; });
    $('sheet').scrollTop = 0;
    $('shade').hidden = false; $('sheet').hidden = false;
    S.shownAt = Date.now();
  }
  function closeFull() {
    $('shade').hidden = true; $('sheet').hidden = true;
    document.body.className = 'pill-mode';
    send('layout', { mode: 'pill' });
  }
  function openProfile(page) {
    if (!S.verified) { if (S.hello && !S.busy) retry(); return; }
    if (S.buying) return;
    $('prof-msg').hidden = true;
    if (page === 'history') return openHistory();
    if (page === 'games') return openGames();
    if (page === 'creator') return openCreator();
    drawProfile(); openFull('profile');
  }
  function retry() {
    S.busy = true; document.body.classList.add('verifying'); $('pill-bal').textContent = '…';
    (S.session ? prove(0, 0) : rpc('astro_session_start', { p_game: S.hello.game }).then(function (s) { S.session = s.session; return prove(0, 0); }))
      .then(function (st) { S.busy = false; ready(st); })
      .catch(function (e) { S.busy = false; failed(String(e && e.message || e)); });
  }

  // ---------- buying ----------
  var reasons = {
    not_enough: 'You do not have enough Astro Tokens yet. Keep playing to earn more.',
    day_limit: 'You reached today\'s spending limit. Try again tomorrow.',
    shop_closed: 'This shop is closed right now.',
    already_owned: 'You already own this.',
    not_for_sale: 'This item is not for sale.',
    not_verified: 'Your Astro account is not connected yet.',
    rate_limited: 'Too many tries. Wait a minute.',
    too_fast: 'Hold the button a little longer.',
    ticket_expired: 'That took too long. Try again.',
    price_changed: 'The price just changed. Try again.',
    plaza_only: 'Avatar items are sold in Astro Plaza.',
    bad_item: 'That item is not for sale.'
  };
  function finish(status, data) {
    var m = { req: S.buying.req, status: status };
    for (var k in data) m[k] = data[k];
    S.buying = null;
    send('purchase', m);
  }
  function openBuy(product, req, isItem) {
    if (S.buying) return send('purchase', { req: req, status: 'failed', reason: 'busy' });
    if (!S.verified) return send('purchase', { req: req, status: 'failed', reason: 'not_verified' });
    S.buying = { req: req, product: product, ticket: null, item: !!isItem };
    $('buy-msg').hidden = true;
    var call = isItem ? rpc('astro_item_start', { p_item: product }) : rpc('astro_buy_start', { p_game: S.hello.game, p_product: product });
    call.then(function (t) {
      if (!S.buying || S.buying.req !== req) return;
      var key = isItem ? { item: product } : { product: product };
      if (!t.ok) { showResult(false, reasons[t.reason] || 'This purchase is not possible.'); key.reason = t.reason; return finish('failed', key); }
      S.buying.ticket = t.ticket; S.buying.test = !!t.test;
      $('buy-name').textContent = t.name;
      $('buy-desc').textContent = isItem ? cap(t.rarity || '') + ' ' + kindName(t.kind) : (t.description || '');
      $('buy-odds').hidden = !t.odds; $('buy-odds').textContent = t.odds ? 'Odds: ' + t.odds : '';
      $('buy-price').textContent = fmt(t.price);
      $('buy-after').textContent = fmt(t.balance_after);
      $('buy-test').hidden = !t.test;
      placeHold();
      openFull('buy');
    }).catch(function (e) {
      showResult(false, reasons[String(e.message)] || 'Something went wrong. Try again.');
      finish('failed', { product: product, reason: String(e.message) });
    });
  }
  // The hold button lands somewhere new every time, so a game cannot line up a fake button over it.
  function placeHold() {
    var z = $('hold-zone'), b = $('hold');
    var w = z.clientWidth || 320, h = 190, size = 128;
    b.style.left = Math.round(8 + Math.random() * Math.max(0, w - size - 16)) + 'px';
    b.style.top = Math.round(8 + Math.random() * (h - size - 16)) + 'px';
    setRing(0); b.disabled = false; $('hold-label').textContent = 'Hold to buy';
  }
  function setRing(p) { $('ring').style.strokeDashoffset = String(339.3 * (1 - p)); }
  var holdStart = 0, holdRaf = 0;
  function holdDown(e) {
    if (!S.buying || !S.buying.ticket || $('hold').disabled) return;
    e.preventDefault();
    if (Date.now() - S.shownAt < MIN_SHOW_MS) return;   // no instant taps right after the sheet appears
    holdStart = performance.now();
    var step = function (t) {
      var p = Math.min(1, (t - holdStart) / HOLD_MS); setRing(p);
      if (p >= 1) { holdStart = 0; confirmBuy(); return; }
      if (holdStart) holdRaf = requestAnimationFrame(step);
    };
    holdRaf = requestAnimationFrame(step);
  }
  function holdUp() { if (holdStart) { holdStart = 0; cancelAnimationFrame(holdRaf); setRing(0); } }
  function confirmBuy() {
    var b = S.buying; if (!b) return;
    $('hold').disabled = true; $('hold-label').textContent = 'Buying…';
    var call = b.item ? rpc('astro_item_confirm', { p_ticket: b.ticket, p_request: b.req }) : rpc('astro_buy_confirm', { p_ticket: b.ticket, p_request: b.req });
    call.then(function (r) {
      if (!r.ok) {
        if (r.reason === 'too_fast') { placeHold(); $('buy-msg').textContent = reasons.too_fast; $('buy-msg').hidden = false; return; }
        showResult(false, reasons[r.reason] || 'This purchase did not go through.');
        return finish('failed', b.item ? { item: b.product, reason: r.reason } : { product: b.product, reason: r.reason });
      }
      if (typeof r.balance === 'number') setBalance(r.balance);
      if (b.item) {
        if ((S.state.inventory || []).indexOf(r.item) < 0) (S.state.inventory = S.state.inventory || []).push(r.item);
        showResult(true, 'It is yours. Try it on!');
        finish('bought', { item: r.item, kind: r.kind });
        sendProfile();
        return;
      }
      showResult(true, r.test ? 'Test purchase done. Nothing was charged.' : 'It is yours. Enjoy!');
      finish('bought', { purchaseId: r.purchase_id, product: r.product, test: !!r.test });
      if (r.kind === 'pass') rpc('astro_init', { p_game: S.hello.game }).then(function (st) { S.state = st; send('passes', { list: st.passes || [] }); sendProducts(); }).catch(function () {});
    }).catch(function (e) {
      showResult(false, 'Something went wrong. Nothing was charged twice; try again.');
      finish('failed', b.item ? { item: b.product, reason: String(e.message) } : { product: b.product, reason: String(e.message) });
    });
  }
  function cancelBuy() { if (S.buying) finish('cancelled', S.buying.item ? { item: S.buying.product } : { product: S.buying.product }); closeFull(); }
  function showResult(ok, text) {
    $('result-icon').className = 'result-icon' + (ok ? '' : ' bad');
    $('result-title').textContent = ok ? 'Bought' : 'Not bought';
    $('result-text').textContent = text;
    openFull('result');
  }

  // ---------- profile data for the game (Astro Plaza draws the avatar from it) ----------
  function sendProfile() {
    var st = S.state || {};
    send('profile', { accountId: st.account_id || null, username: st.username || null, avatar: st.avatar || {},
      inventory: (st.inventory || []).slice(0, 500), creator: st.creator || null });
  }
  function saveAvatar(req, avatar) {
    if (!S.verified) return send('avatar-saved', { req: req, ok: false, reason: 'not_verified' });
    var raw; try { raw = JSON.stringify(avatar); } catch (e) { raw = ''; }
    if (!raw || raw.length > 4000) return send('avatar-saved', { req: req, ok: false, reason: 'bad_avatar' });
    rpc('astro_avatar_save', { p_avatar: avatar }).then(function (r) {
      if (!r || !r.ok) return send('avatar-saved', { req: req, ok: false, reason: (r && r.reason) || 'failed' });
      S.state.avatar = r.avatar; drawPill();
      send('avatar-saved', { req: req, ok: true, avatar: r.avatar });
      sendProfile();
    }).catch(function (e) {
      var msg = String(e && e.message || e), code = (msg.match(/not_owned|bad_item|bad_avatar|plaza_only|rate_limited/) || ['failed'])[0];
      send('avatar-saved', { req: req, ok: false, reason: code });
    });
  }

  // ---------- small DOM helpers (all text goes in as text) ----------
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function cap(t) { t = String(t || ''); return t.charAt(0).toUpperCase() + t.slice(1); }
  function kindName(k) { return ({ shirt: 'shirt', pants: 'pants', tshirt: 'T-shirt', face: 'face', hair: 'hair', hat: 'hat', face_acc: 'face accessory', neck: 'neck item', back: 'back item', emote: 'emote' })[k] || 'item'; }
  function when(t) { var d = new Date(t); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
  function tag(text, cls) { return el('span', 'tag' + (cls ? ' ' + cls : ''), text); }
  function loading(box) { box.textContent = ''; box.appendChild(el('p', 'muted small', 'Loading…')); }
  function errorIn(box) { box.textContent = ''; box.appendChild(el('p', 'msg bad', 'Could not load. Try again in a moment.')); }

  // ---------- purchases, with "Report a problem" ----------
  function openHistory() {
    openFull('history');
    var box = $('history-list'); loading(box);
    rpc('astro_my_purchases', { p_limit: 50 }).then(function (rows) {
      box.textContent = '';
      if (!rows || !rows.length) { box.appendChild(el('p', 'muted small', 'No purchases yet.')); return; }
      rows.forEach(function (r) {
        var row = el('div', 'row'), top = el('div', 'top');
        top.appendChild(el('b', null, r.name)); top.appendChild(el('span', null, fmt(r.price)));
        row.appendChild(top);
        var sub = el('div', 'sub', (r.game || '') + ' · ' + when(r.at) + ' ');
        if (r.refunded) sub.appendChild(tag('Refunded', 'no'));
        else if (r.test) sub.appendChild(tag('Test', 'wait'));
        else if (r.kind === 'product' && !r.claimed) sub.appendChild(tag('Not handed out yet', 'wait'));
        row.appendChild(sub);
        var act = el('div', 'act'), rep = el('button', 'mini', 'Report a problem'); rep.type = 'button';
        rep.addEventListener('click', function () { reportForm(row, act, r); });
        act.appendChild(rep); row.appendChild(act);
        box.appendChild(row);
      });
    }).catch(function () { errorIn(box); });
  }
  function reportForm(row, act, r) {
    act.textContent = '';
    var t = el('textarea'); t.maxLength = 450; t.placeholder = 'What went wrong?';
    var send1 = el('button', 'mini go', 'Send'); send1.type = 'button';
    var no = el('button', 'mini', 'Cancel'); no.type = 'button';
    act.appendChild(t); act.appendChild(send1); act.appendChild(no);
    no.addEventListener('click', function () { openHistory(); });
    send1.addEventListener('click', function () {
      var msg = t.value.trim(); if (!msg) return;
      send1.disabled = true;
      if (r.kind === 'item') msg = 'Avatar item "' + r.name + '" (' + r.price + '): ' + msg;
      rpc('astro_report', { p_game: r.game_id || '', p_purchase: r.kind === 'product' ? r.purchase_id : null, p_message: msg }).then(function (x) {
        act.textContent = ''; act.appendChild(el('p', 'msg', x && x.ok ? 'Thanks. David will look at it.' : (x && x.reason === 'rate_limited' ? 'You sent a lot of reports today. Try tomorrow.' : 'Could not send. Try again.')));
      }).catch(function (e) {
        act.textContent = ''; act.appendChild(el('p', 'msg bad', /rate_limited/.test(String(e.message)) ? 'You sent a lot of reports today. Try tomorrow.' : 'Could not send. Try again.'));
      });
    });
  }

  // ---------- games played ----------
  function openGames() {
    openFull('games');
    var box = $('games-list'); loading(box);
    rpc('astro_my_games', {}).then(function (rows) {
      box.textContent = '';
      if (!rows || !rows.length) { box.appendChild(el('p', 'muted small', 'Play an Astro game and it shows up here.')); return; }
      rows.forEach(function (g) {
        var row = el('div', 'row'), top = el('div', 'top');
        top.appendChild(el('b', null, g.name)); if (g.hub) top.appendChild(tag('Hub', 'ok'));
        row.appendChild(top); row.appendChild(el('div', 'sub', 'Last played ' + when(g.last)));
        if (g.id === S.hello.game) row.appendChild(el('div', 'sub', 'You are here.'));
        box.appendChild(row);
      });
    }).catch(function () { errorIn(box); });
  }

  // ---------- creators ----------
  var crReasons = {
    not_owner: 'This game belongs to another Astrocade account.',
    game_not_found: 'Astrocade does not know that game. Check the link.',
    already_connected: 'That game is already connected.',
    too_many_games: 'You can connect up to 10 games.',
    blocked: 'Your creator account is blocked.',
    bad_game: 'That does not look like an Astrocade game link.',
    not_verified: 'Your Astro account is not connected yet.',
    not_signed_in: 'Your Astro account is not connected yet.',
    not_a_creator: 'Connect a game first.',
    too_many_products: 'A game can sell up to 20 products.'
  };
  function openCreator() {
    openFull('creator');
    $('cr-msg').hidden = true;
    loadCreator();
  }
  function loadCreator() {
    var box = $('cr-games'); loading(box);
    rpc('astro_creator_status', {}).then(function (c) {
      var st = c.status;
      $('cr-status').textContent = !st ? 'Connect a game you made on Astrocade. You get ' + (c.share_pct || 60) + '% of the tokens players spend in it, paid out ' + c.hold_days + ' days after each purchase.'
        : st === 'pending' ? 'Waiting for David to approve you. You can already add products and test them for free in your game.'
        : st === 'approved' ? 'Approved creator. Your share: ' + c.share_pct + '%. Shares are paid ' + c.hold_days + ' days after each purchase.'
        : 'Your creator account is blocked.';
      var earn = $('cr-earn'); earn.textContent = '';
      if (st) {
        earn.hidden = false;
        earn.appendChild(el('b', null, 'Your share'));
        earn.appendChild(el('div', 'sub', 'On hold: ' + fmt(c.earnings.pending) + ' · Paid out: ' + fmt(c.earnings.released)));
        if (c.earnings.next_release) earn.appendChild(el('div', 'sub', 'Next payout: ' + when(c.earnings.next_release)));
      } else earn.hidden = true;
      box.textContent = '';
      (c.games || []).forEach(function (g) { box.appendChild(creatorGame(g)); });
    }).catch(function () { errorIn(box); });
  }
  function creatorGame(g) {
    var row = el('div', 'row'), top = el('div', 'top');
    top.appendChild(el('b', null, g.name));
    top.appendChild(g.review_mode ? tag('In review', 'wait') : g.shop_open ? tag('Live', 'ok') : tag('Shop closed', 'no'));
    row.appendChild(top);
    var idl = el('div', 'sub', 'Game id for Astro.init: '); idl.appendChild(el('span', 'code', g.id)); row.appendChild(idl);
    var list = el('div', 'list');
    (g.products || []).forEach(function (p) {
      var pr = el('div', 'sub');
      pr.appendChild(document.createTextNode(p.name + ' · ' + p.kind + ' · ' + fmt(p.price) + ' '));
      pr.appendChild(p.status === 'approved' ? tag('Approved', 'ok') : p.status === 'rejected' ? tag('Rejected', 'no') : tag('Waiting for review', 'wait'));
      var rm = el('button', 'mini', 'Remove'); rm.type = 'button'; rm.style.marginLeft = '6px';
      rm.addEventListener('click', function () {
        if (rm.dataset.sure !== '1') { rm.dataset.sure = '1'; rm.textContent = 'Tap again to remove'; return; }
        rm.disabled = true;
        rpc('astro_creator_remove_product', { p_game: g.id, p_id: p.id }).then(loadCreator).catch(function () { rm.textContent = 'Failed'; });
      });
      pr.appendChild(rm);
      list.appendChild(pr);
    });
    row.appendChild(list);
    var act = el('div', 'act'), add = el('button', 'mini go', 'Add a product'); add.type = 'button';
    add.addEventListener('click', function () { productForm(act, g); });
    act.appendChild(add); row.appendChild(act);
    return row;
  }
  var BANDS = { small: [20, 60], medium: [61, 150], big: [151, 300], pass: [300, 1500] };
  function productForm(act, g) {
    act.textContent = '';
    var f = el('div', 'card');
    var id = el('input'); id.placeholder = 'Product id (like card_pack_10)'; id.maxLength = 40;
    var name = el('input'); name.placeholder = 'Name players see'; name.maxLength = 40;
    var kind = el('select');
    [['small', 'Small boost (20–60)'], ['medium', 'Medium (61–150)'], ['big', 'Big bundle (151–300)'], ['pass', 'Pass, forever (300–1500)']].forEach(function (k) {
      var o = el('option', null, k[1]); o.value = k[0]; kind.appendChild(o);
    });
    var price = el('input'); price.type = 'number'; price.inputMode = 'numeric'; price.placeholder = 'Price in tokens';
    var desc = el('input'); desc.placeholder = 'What it does (short)'; desc.maxLength = 200;
    var odds = el('input'); odds.placeholder = 'Odds, if it is random (like Common 70%, Rare 30%)'; odds.maxLength = 200;
    var msg = el('p', 'msg', ''); msg.hidden = true;
    var save = el('button', 'primary wide', 'Send for review'); save.type = 'button';
    [id, name, kind, price, desc, odds, save, msg].forEach(function (x) { f.appendChild(x); });
    act.appendChild(f);
    save.addEventListener('click', function () {
      var pid = id.value.trim().toLowerCase(), nm = name.value.trim(), k = kind.value, pr = parseInt(price.value, 10), b = BANDS[k];
      var bad = !/^[a-z0-9_-]{2,40}$/.test(pid) ? 'Product id: 2–40 letters, digits, _ or -.' : !nm ? 'Give it a name.' :
        !(pr >= b[0] && pr <= b[1]) ? 'Price for this kind: ' + b[0] + '–' + b[1] + '.' : '';
      if (bad) { msg.textContent = bad; msg.hidden = false; return; }
      save.disabled = true;
      rpc('astro_creator_submit_product', { p_game: g.id, p_id: pid, p_name: nm, p_kind: k, p_price: pr,
        p_description: desc.value.trim() || null, p_image: null, p_odds: odds.value.trim() || null }).then(function (r) {
        if (r && r.ok) return loadCreator();
        save.disabled = false; msg.textContent = crReasons[r && r.reason] || 'Could not save.'; msg.hidden = false;
      }).catch(function (e) {
        save.disabled = false; var m = String(e.message);
        msg.textContent = /products_price_band/.test(m) ? 'That price does not fit the kind.' : crReasons[(m.match(/not_a_creator|not_your_game|too_many_products|rate_limited/) || [''])[0]] || 'Could not save.';
        msg.hidden = false;
      });
    });
  }
  function connectGame() {
    var link = $('cr-link').value.trim(), msg = $('cr-msg'), b = $('cr-connect');
    if (!/[0-9A-Za-z]{26}/.test(link)) { msg.textContent = crReasons.bad_game; msg.hidden = false; return; }
    b.disabled = true; msg.hidden = true;
    verify({ action: 'creator_claim', astrocadeGameId: link }).then(function (r) {
      b.disabled = false;
      if (r && r.ok) { $('cr-link').value = ''; msg.textContent = (r.existing ? 'Already connected: ' : 'Connected: ') + r.name + '. Use the game id ' + r.game_id + ' in Astro.init.'; msg.hidden = false; return loadCreator(); }
      msg.textContent = crReasons[(r && (r.reason || r.error))] || 'Could not connect. Try again.'; msg.hidden = false;
    }).catch(function () { b.disabled = false; msg.textContent = 'Could not connect. Try again.'; msg.hidden = false; });
  }

  // ---------- buttons ----------
  $('go-history').addEventListener('click', openHistory);
  $('go-games').addEventListener('click', openGames);
  $('go-creator').addEventListener('click', openCreator);
  $('cr-connect').addEventListener('click', connectGame);
  Array.prototype.forEach.call(document.querySelectorAll('.back'), function (b) { b.addEventListener('click', function () { drawProfile(); openFull('profile'); }); });
  $('pill').addEventListener('click', openProfile);
  $('close').addEventListener('click', function () { if (S.buying) cancelBuy(); else closeFull(); });
  $('shade').addEventListener('click', function () { if (S.buying) cancelBuy(); else closeFull(); });
  $('cancel').addEventListener('click', cancelBuy);
  $('result-ok').addEventListener('click', closeFull);
  $('daily-btn').addEventListener('click', claimDaily);
  $('hold').addEventListener('pointerdown', holdDown);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { $('hold').addEventListener(ev, holdUp); });
  $('hold').addEventListener('contextmenu', function (e) { e.preventDefault(); });

  send('loaded', {});
})();
