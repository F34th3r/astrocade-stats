/*
 * Astro Menu v1 — the locked part of Astro Tokens.
 * Runs on David's address inside every connected game. The game cannot read this page or press
 * its buttons; it can only send the requests listed in PROTOCOL below. The session token, the
 * balance and the prices stay here and on the server.
 *
 * PROTOCOL v1 (window.postMessage, every message is { astro: 1, type, ... })
 *   game -> menu: hello {game, astrocadeGameId, userId, realScore, helper}
 *                 proof-written {id, ok, rank}      active      milestone {id}
 *                 open {what: 'profile'}            buy {id, req}       claim {purchaseId}
 *   menu -> game: layout {mode: 'pill'|'full'}      write-proof {id, score}
 *                 ready {verified, name, avatar, passes, unclaimed, reason}
 *                 purchase {req, status: 'bought'|'cancelled'|'failed', purchaseId, product, test, reason}
 *                 passes {list}      earned {amount, reason}      health {raf, vis} every 2 s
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
        if (m.what === 'profile') openProfile();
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
    if (S.verified) setInterval(tick, 60000);
  }
  function failed(reason) {
    document.body.classList.remove('verifying');
    S.verified = false;
    $('pill-name').textContent = 'Astro';
    $('pill-bal').textContent = 'Tap to retry';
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
    if (!S.verified) { $('pill-name').textContent = 'Astro'; $('pill-bal').textContent = 'Tap to retry'; return; }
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
    ['profile', 'buy', 'result'].forEach(function (k) { $(k).hidden = k !== which; });
    $('shade').hidden = false; $('sheet').hidden = false;
    S.shownAt = Date.now();
  }
  function closeFull() {
    $('shade').hidden = true; $('sheet').hidden = true;
    document.body.className = 'pill-mode';
    send('layout', { mode: 'pill' });
  }
  function openProfile() {
    if (!S.verified) { if (S.hello && !S.busy) retry(); return; }
    if (S.buying) return;
    $('prof-msg').hidden = true;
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
    price_changed: 'The price just changed. Try again.'
  };
  function finish(status, data) {
    var m = { req: S.buying.req, status: status };
    for (var k in data) m[k] = data[k];
    S.buying = null;
    send('purchase', m);
  }
  function openBuy(product, req) {
    if (S.buying) return send('purchase', { req: req, status: 'failed', reason: 'busy' });
    if (!S.verified) return send('purchase', { req: req, status: 'failed', reason: 'not_verified' });
    S.buying = { req: req, product: product, ticket: null };
    $('buy-msg').hidden = true;
    rpc('astro_buy_start', { p_game: S.hello.game, p_product: product }).then(function (t) {
      if (!S.buying || S.buying.req !== req) return;
      if (!t.ok) { showResult(false, reasons[t.reason] || 'This purchase is not possible.'); return finish('failed', { product: product, reason: t.reason }); }
      S.buying.ticket = t.ticket; S.buying.test = !!t.test;
      $('buy-name').textContent = t.name;
      $('buy-desc').textContent = t.description || '';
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
    rpc('astro_buy_confirm', { p_ticket: b.ticket, p_request: b.req }).then(function (r) {
      if (!r.ok) {
        if (r.reason === 'too_fast') { placeHold(); $('buy-msg').textContent = reasons.too_fast; $('buy-msg').hidden = false; return; }
        showResult(false, reasons[r.reason] || 'This purchase did not go through.');
        return finish('failed', { product: b.product, reason: r.reason });
      }
      if (typeof r.balance === 'number') setBalance(r.balance);
      showResult(true, r.test ? 'Test purchase done. Nothing was charged.' : 'It is yours. Enjoy!');
      finish('bought', { purchaseId: r.purchase_id, product: r.product, test: !!r.test });
      if (r.kind === 'pass') rpc('astro_init', { p_game: S.hello.game }).then(function (st) { S.state = st; send('passes', { list: st.passes || [] }); }).catch(function () {});
    }).catch(function (e) {
      showResult(false, 'Something went wrong. Nothing was charged twice; try again.');
      finish('failed', { product: b.product, reason: String(e.message) });
    });
  }
  function cancelBuy() { if (S.buying) finish('cancelled', { product: S.buying.product }); closeFull(); }
  function showResult(ok, text) {
    $('result-icon').className = 'result-icon' + (ok ? '' : ' bad');
    $('result-title').textContent = ok ? 'Bought' : 'Not bought';
    $('result-text').textContent = text;
    openFull('result');
  }

  // ---------- buttons ----------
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
