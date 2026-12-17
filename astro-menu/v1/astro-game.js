/*
 * astro-game.js v1 — the small helper an Astrocade game includes to use Astro Tokens.
 * It shows the locked Astro Menu (from David's address) in a corner of the game and passes
 * requests to it. It holds no secrets: login, balance and prices live in the menu and on the server.
 *
 *   await Astro.init({ lib, game: 'my-game-id', realScore: () => bestScore });   // in play mode only
 *   const r = await Astro.buy('card_pack_10');   // r.status: 'bought' | 'cancelled' | 'failed'
 *   if (r.status === 'bought') { giveItem(r.product); Astro.claim(r.purchaseId); }
 *   Astro.on('purchase', r => ...)   // also fires at start for purchases the game never handed out
 *   Astro.hasPass('vip'); Astro.milestone('first_win'); Astro.openProfile();   // or openProfile('history' | 'games' | 'creator')
 *   Astro.on('profile', p => ...)   // { accountId, username, avatar, inventory, creator }: draw the player's avatar
 *   Astro Plaza only: await Astro.buyItem('hat_crown') → { status, item }; await Astro.saveAvatar(avatar) → { ok, avatar, reason }
 *   lib.addPlayerScoreToLeaderboard(Astro.leaderboardScore(real)); show Astro.decodeScore(entry.score)
 *   Astro.on('menu-failed', e => ...)   // the menu could not load at all (show a small note if you like)
 *   Astro.price('vip') → 900 (or null until the menu sent prices; Astro.on('products', list => redraw shop))
 */
(function (global) {
  'use strict';
  var VERSION = 1;
  var MENU_URL = 'https://f34th3r.github.io/astrocade-stats/astro-menu/v1/';
  var M = 1000000;

  var frame = null, opts = null, listeners = {}, pending = {}, readyInfo = null, readyWaiters = [];
  var lastActive = 0, reqN = 0, layout = 'pill';

  function emit(type, data) { (listeners[type] || []).slice().forEach(function (fn) { try { fn(data); } catch (e) { console.error(e); } }); }
  function post(type, data) {
    if (!frame || !frame.contentWindow) return;
    var m = { astro: VERSION, type: type };
    for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) m[k] = data[k];
    frame.contentWindow.postMessage(m, '*');
  }
  function newReq() { reqN++; return 'g' + Date.now().toString(36) + reqN.toString(36) + Math.random().toString(36).slice(2, 8); }

  function place(mode) {
    layout = mode;
    var st = frame.style, o = opts;
    if (mode === 'full') {
      st.left = '0'; st.top = '0'; st.right = 'auto'; st.width = '100%'; st.height = '100%'; st.borderRadius = '0';
    } else {
      st.top = o.top + 'px'; st.width = o.width + 'px'; st.height = o.height + 'px'; st.borderRadius = Math.round(14 * (opts.uiScale || 1.85)) + 'px';
      if (o.corner === 'top-left') { st.left = o.side + 'px'; st.right = 'auto'; } else { st.right = o.side + 'px'; st.left = 'auto'; }
    }
  }

  // The menu normally loads from its own address. Some apps (the Astrocade iPhone app) block frames from
  // other addresses inside games, so if the menu has not said 'loaded' after a few seconds the helper
  // fetches the same menu page and shows it as an inline frame (its scripts and styles still come from
  // the menu address, and it gets its own sandboxed origin, so the game still cannot read it).
  var inlineHtml = null, menuAlive = false, fallbackTimer = null;
  function makeFrame() {
    frame = document.createElement('iframe');
    frame.title = 'Astro Tokens';
    if (inlineHtml) { frame.setAttribute('sandbox', 'allow-scripts'); frame.srcdoc = inlineHtml; }
    else frame.src = opts.menuUrl;
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('allowtransparency', 'true');
    var st = frame.style;
    st.position = 'fixed'; st.margin = '0'; st.padding = '0'; st.maxWidth = 'none'; st.border = '0'; st.background = 'transparent'; st.zIndex = String(opts.zIndex); st.colorScheme = 'normal';
    place(layout === 'full' ? 'full' : 'pill');
    opts.parent.appendChild(frame);
    var mine = frame;
    frame.addEventListener('load', function () { setTimeout(function () { if (frame === mine) { menuLoaded = true; sayHello(); } }, 300); });
    menuAlive = false;
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(function () { if (frame === mine && !menuAlive) noMenu(); }, opts.menuWait);
    Astro.menuMode = inlineHtml ? 'inline' : 'url';
  }
  function inlineMenu(html, base) {
    var parts = [["script-src 'self'", 'script-src ' + base], ["style-src 'self'", 'style-src ' + base],
                 ['href="menu.css"', 'href="' + base + 'menu.css"'], ['src="menu.js"', 'src="' + base + 'menu.js"']];
    for (var i = 0; i < parts.length; i++) { if (html.indexOf(parts[i][0]) < 0) return null; html = html.split(parts[i][0]).join(parts[i][1]); }
    return html;
  }
  function noMenu() {
    if (inlineHtml) { Astro.menuMode = 'none'; emit('menu-failed', { reason: 'inline_menu_silent' }); return; }
    var base = opts.menuUrl.replace(/[^/]*$/, '');
    fetch(base + 'index.html', { cache: 'no-cache', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.text(); })
      .then(function (html) {
        var inl = inlineMenu(html, base);
        if (!inl) throw new Error('menu_page_changed');
        inlineHtml = inl;
        var old = frame; frame = null; helloSent = false; menuLoaded = false;
        if (old && old.parentNode) old.parentNode.removeChild(old);
        makeFrame();
        emit('menu-mode', { mode: 'inline' });
      })
      .catch(function (e) { Astro.menuMode = 'none'; emit('menu-failed', { reason: String(e && e.message || e) }); });
  }

  // Some browsers sometimes stop drawing the menu frame while it still takes taps (seen on Astrocade).
  // The menu reports how many frames it drew every 2 s; if it drew none twice in a row while the game
  // itself is drawing, the frame is rebuilt (at most twice per visit). The new menu proves the player again.
  var gameRaf = 0, stalls = 0, rebuilds = 0;
  function onHealth(m) {
    var gr = gameRaf; gameRaf = 0;
    emit('health', { raf: m.raf, vis: m.vis, gameRaf: gr, rebuilds: rebuilds });
    var stalled = m.raf === 0 && m.vis === 'visible' && document.visibilityState === 'visible' && gr > 10;
    stalls = stalled ? stalls + 1 : 0;
    if (stalls >= 2 && rebuilds < 2) rebuild();
  }
  function rebuild() {
    rebuilds++; stalls = 0;
    Object.keys(pending).forEach(function (k) { var p = pending[k]; delete pending[k]; p({ status: 'failed', reason: 'menu_restarted' }); });
    var old = frame; frame = null; helloSent = false; menuLoaded = false;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    makeFrame();
    emit('rebuilt', { count: rebuilds });
  }

  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow) return;   // only our menu frame
    var m = e.data;
    if (!m || typeof m !== 'object' || m.astro !== VERSION) return;
    menuAlive = true;
    switch (m.type) {
      case 'loaded': menuAlive = true; menuLoaded = true; sayHello(); break;
      case 'layout': place(m.mode === 'full' ? 'full' : 'pill'); break;
      case 'write-proof':
        Promise.resolve().then(function () { return opts.lib.addPlayerScoreToLeaderboard(Number(m.score), 1); })
          .then(function (r) { post('proof-written', { id: m.id, ok: true, rank: r && typeof r.userRank === 'number' ? r.userRank : null }); })
          .catch(function () { post('proof-written', { id: m.id, ok: false }); });
        break;
      case 'ready':
        readyInfo = { verified: !!m.verified, name: m.name || null, avatar: m.avatar || null, passes: Array.isArray(m.passes) ? m.passes : [],
                      reviewMode: !!m.reviewMode, reason: m.reason || null };
        Astro.passes = readyInfo.passes.slice();
        readyWaiters.splice(0).forEach(function (fn) { fn(readyInfo); });
        emit('ready', readyInfo);
        (m.unclaimed || []).forEach(function (u) { emit('purchase', { status: 'bought', purchaseId: u.purchase_id, product: u.product, test: !!u.test, unclaimed: true }); });
        break;
      case 'passes': Astro.passes = Array.isArray(m.list) ? m.list.slice() : []; emit('passes', Astro.passes); break;
      case 'products':
        Astro.products = (Array.isArray(m.list) ? m.list : []).map(function (p) { return { id: String(p.id), name: String(p.name), kind: String(p.kind), price: Number(p.price) || 0, owned: !!p.owned }; });
        emit('products', Astro.products);
        break;
      case 'earned': emit('earned', { amount: m.amount, reason: m.reason }); break;
      case 'health': onHealth(m); break;
      case 'purchase':
        var r = { status: m.status, purchaseId: m.purchaseId || null, product: m.product || null, test: !!m.test, reason: m.reason || null };
        if (m.item) { r.item = m.item; r.kind = m.kind || null; }
        var p = pending[m.req]; delete pending[m.req];
        if (p) p(r);
        if (r.status === 'bought') emit(m.item ? 'item' : 'purchase', r);
        break;
      case 'avatar-saved':
        var pa = pending[m.req]; delete pending[m.req];
        if (pa) pa({ ok: !!m.ok, avatar: m.avatar || null, reason: m.reason || null });
        break;
      case 'profile':
        Astro.profile = { accountId: m.accountId || null, username: m.username || null, avatar: m.avatar || {},
                          inventory: Array.isArray(m.inventory) ? m.inventory.slice() : [], creator: m.creator || null };
        emit('profile', Astro.profile);
        break;
    }
  }
  var helloSent = false, menuLoaded = false;
  function sayHello() {
    if (helloSent || !menuLoaded || !opts.userId) return;   // the menu must be listening first
    helloSent = true;
    var real = 0; try { real = Math.max(0, Math.floor(Number(opts.realScore ? opts.realScore() : 0)) || 0); } catch (e) { /* 0 */ }
    // the menu is designed for a ~390 px wide phone screen; games are usually 720 px wide before Astrocade scales them
    var w = document.documentElement.clientWidth || 720;
    post('hello', { game: opts.game, astrocadeGameId: opts.astrocadeGameId, userId: opts.userId, realScore: real, helper: VERSION,
                    uiScale: opts.uiScale || Math.max(0.8, Math.min(3, w / 390)) });
  }
  function markActive() {
    var now = Date.now();
    if (now - lastActive > 15000) { lastActive = now; post('active', {}); }
  }

  var Astro = {
    version: VERSION,
    passes: [],
    /** Start once, in play mode. Resolves when the player is verified (or not) — the game never waits on it to play. */
    init: function (o) {
      if (frame) return Astro.ready();
      if (!o || !o.lib || !o.game) throw new Error('Astro.init needs { lib, game }');
      opts = { lib: o.lib, game: o.game, realScore: o.realScore, menuUrl: o.menuUrl || MENU_URL, corner: o.corner || 'top-right',
               top: o.top != null ? o.top : 16, side: o.side != null ? o.side : 16, width: o.width || 300, height: o.height || 92,
               parent: o.parent || document.documentElement, zIndex: o.zIndex || 2147483000, uiScale: o.uiScale, menuWait: o.menuWait || 4000 };
      if (o.menuInline) noMenu(); else makeFrame();
      global.addEventListener('message', onMessage);
      ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) { global.addEventListener(ev, markActive, { passive: true, capture: true }); });
      (function countGameFrame() { gameRaf++; global.requestAnimationFrame(countGameFrame); })();
      Promise.resolve().then(function () { return opts.lib.getUserGameState(); }).then(function (s) {
        opts.userId = s && s.userId; opts.astrocadeGameId = o.astrocadeGameId || (s && s.gameId);
        if (!opts.userId) { readyInfo = { verified: false, reason: 'no_astrocade_user' }; readyWaiters.splice(0).forEach(function (fn) { fn(readyInfo); }); return; }
        sayHello();
      }).catch(function () { readyInfo = { verified: false, reason: 'no_astrocade_user' }; readyWaiters.splice(0).forEach(function (fn) { fn(readyInfo); }); });
      return Astro.ready();
    },
    ready: function () { return readyInfo ? Promise.resolve(readyInfo) : new Promise(function (r) { readyWaiters.push(r); }); },
    on: function (type, fn) { (listeners[type] = listeners[type] || []).push(fn); return function () { listeners[type] = (listeners[type] || []).filter(function (f) { return f !== fn; }); }; },
    /** Ask the menu to sell a product. Only the player can confirm it there. */
    buy: function (productId) {
      var req = newReq();
      return new Promise(function (resolve) {
        if (!frame) return resolve({ status: 'failed', reason: 'not_started' });
        pending[req] = resolve;
        post('buy', { id: String(productId), req: req });
        setTimeout(function () { if (pending[req]) { delete pending[req]; resolve({ status: 'failed', reason: 'timeout' }); } }, 5 * 60000);
      });
    },
    /** Astro Plaza only: buy an avatar item. Resolves { status: 'bought'|'cancelled'|'failed', item, reason }. */
    buyItem: function (itemId) {
      var req = newReq();
      return new Promise(function (resolve) {
        if (!frame) return resolve({ status: 'failed', reason: 'not_started' });
        pending[req] = resolve;
        post('buy-item', { id: String(itemId), req: req });
        setTimeout(function () { if (pending[req]) { delete pending[req]; resolve({ status: 'failed', reason: 'timeout' }); } }, 5 * 60000);
      });
    },
    /** Astro Plaza only: save the avatar (every worn item must be free or owned). Resolves { ok, avatar, reason }. */
    saveAvatar: function (avatar) {
      var req = newReq();
      return new Promise(function (resolve) {
        if (!frame) return resolve({ ok: false, reason: 'not_started' });
        pending[req] = resolve;
        post('save-avatar', { req: req, avatar: avatar });
        setTimeout(function () { if (pending[req]) { delete pending[req]; resolve({ ok: false, reason: 'timeout' }); } }, 30000);
      });
    },
    profile: null,
    /** 'url' (normal), 'inline' (fallback for apps that block the menu address) or 'none' (menu could not load). */
    menuMode: 'url',
    /** Tell the server the item was handed out, so it is not offered again as unclaimed. */
    claim: function (purchaseId) { if (purchaseId) post('claim', { purchaseId: Number(purchaseId) }); },
    hasPass: function (id) { return Astro.passes.indexOf(id) >= 0; },
    /** Products of this game with their token prices, sent by the menu once the player is verified (event 'products'). */
    products: [],
    /** Price in tokens to show next to a product in the game's own shop, or null before the menu sent it. */
    price: function (id) { for (var i = 0; i < Astro.products.length; i++) if (Astro.products[i].id === id) return Astro.products[i].price; return null; },
    milestone: function (id) { post('milestone', { id: String(id) }); return Promise.resolve(); },
    activity: markActive,
    openProfile: function (page) { post('open', { what: page === 'history' || page === 'games' || page === 'creator' ? page : 'profile' }); },
    /** Leaderboard scores of games that use Astro: write leaderboardScore(real), show decodeScore(score). */
    leaderboardScore: function (real) { return Math.max(0, Math.floor(Number(real) || 0)) * M; },
    decodeScore: function (score) { return Math.floor(Number(score) / M); },
    get layout() { return layout; }
  };
  global.Astro = Astro;
})(typeof window !== 'undefined' ? window : globalThis);
