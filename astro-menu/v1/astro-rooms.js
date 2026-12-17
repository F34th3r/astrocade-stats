/*
 * astro-rooms.js v1 — peer-to-peer rooms for Astro games (optional, next to astro-game.js).
 * Players in the same room see each other: positions go straight between browsers (WebRTC data
 * channels); Supabase Realtime only introduces the players and relays when a direct link fails.
 * Nothing here can touch tokens: it uses the public key and no login.
 *
 *   const room = await AstroRooms.join('my-game', 'main', {
 *     meta: () => ({ aid: Astro.profile && Astro.profile.accountId }),   // shown to others (public id)
 *     onJoin(p) {}, onLeave(p) {}, onUpdate(p) {},                        // p.id, p.aid
 *     onEvent(p, name, data) {},                                          // room.emit(name, data)
 *     onHost(isHost, hostId) {}                                           // host migration
 *   });
 *   room.send([x, y, z, yaw, anim])  ← ~15 a second, latest wins     room.sample(p.id) ← smoothed state
 *   room.isHost() · room.hostId() · room.players · room.leave()
 *   AstroRooms.profiles([aid, ...]) → [{ account_id, username, avatar }]
 *
 * Host: the player with the smallest id. When the host leaves, every client picks the next one at
 * the same moment (same rule, same player list), so there is never a gap or two hosts for long.
 * The host should own shared world state (enemies, timers, round results) and send it with emit().
 */
(function (global) {
  'use strict';
  var URL = 'https://sluiayafuftcftoqjcka.supabase.co';
  var KEY = 'sb_publishable_JGCKn14Bt03Vbj7MMLr5Hw_Oy0R-B0w';
  var LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js';
  var sb = null, libP = null, current = null;

  function loadLib() {
    if (global.supabase && global.supabase.createClient) return Promise.resolve(global.supabase);
    if (libP) return libP;
    libP = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = LIB; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = function () { global.supabase ? res(global.supabase) : rej(new Error('network')); };
      s.onerror = function () { libP = null; rej(new Error('network')); };
      document.head.appendChild(s);
    });
    return libP;
  }
  function client() {
    if (sb) return Promise.resolve(sb);
    return loadLib().then(function (lib) {
      sb = lib.createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      return sb;
    });
  }
  function randomId() {
    var a = new Uint8Array(8); (global.crypto || {}).getRandomValues ? global.crypto.getRandomValues(a) : a.forEach(function (_, i) { a[i] = Math.random() * 256; });
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  var AstroRooms = {
    version: 1,
    join: function (game, roomId, h) {
      h = h || {};
      if (current) current.leave();
      return client().then(function (sb) {
        var me = randomId(), hz = h.rate || 15, gap = 1000 / hz, RELAY_GAP = 500;
        var ice = h.iceServers || [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
        var ch = sb.channel('room:' + String(game).slice(0, 40) + ':' + String(roomId).slice(0, 40), { config: { presence: { key: me }, broadcast: { self: false, ack: false } } });
        var players = new Map(), lastSent = 0, lastState = null, pendingState = null, timer = null, lastRelay = 0, closed = false, host = me;
        var canP2P = typeof RTCPeerConnection !== 'undefined';
        function meta() { var m = {}; try { m = (h.meta && h.meta()) || {}; } catch (e) { m = {}; } return { aid: m.aid || null, v: Date.now() }; }
        function ensure(id, m) { var p = players.get(id); if (!p) { p = { id: id, aid: null, buf: [], pc: null, dcS: null, dcE: null, p2p: false, relay: false }; players.set(id, p); } if (m) p.aid = m.aid || null; return p; }
        function onState(p, s) { p.buf.push({ t: performance.now(), s: s }); if (p.buf.length > 30) p.buf.shift(); }
        function sig(to, data) { ch.send({ type: 'broadcast', event: 'sig', payload: { from: me, to: to, d: data } }); }
        function wire(p, dc) {
          dc.onopen = function () { if (dc.label === 's') { p.p2p = true; p.relay = false; } };
          dc.onclose = function () { if (dc.label === 's') p.p2p = false; };
          dc.onmessage = function (ev) { var m; try { m = JSON.parse(ev.data); } catch (e) { return; } if (dc.label === 's') onState(p, m); else if (h.onEvent) h.onEvent(p, m.n, m.d); };
          if (dc.label === 's') p.dcS = dc; else p.dcE = dc;
        }
        function connect(p) {
          if (!canP2P || p.pc || closed) return;
          var pc = p.pc = new RTCPeerConnection({ iceServers: ice });
          pc.onicecandidate = function (e) { if (e.candidate) sig(p.id, { c: e.candidate }); };
          pc.ondatachannel = function (e) { wire(p, e.channel); };
          pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed') { p.relay = true; p.p2p = false; } };
          if (me < p.id) {   // the smaller id makes the offer
            wire(p, pc.createDataChannel('s', { ordered: false, maxRetransmits: 0 }));
            wire(p, pc.createDataChannel('e', { ordered: true }));
            pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () { sig(p.id, { sdp: pc.localDescription }); }).catch(function () { p.relay = true; });
          }
          setTimeout(function () { if (!p.p2p && players.has(p.id)) p.relay = true; }, 8000);
        }
        function drop(p) { try { p.pc && p.pc.close(); } catch (e) { /* closed */ } p.pc = p.dcS = p.dcE = null; p.p2p = false; }
        function elect() {
          var ids = [me]; players.forEach(function (_, id) { ids.push(id); }); ids.sort();
          if (ids[0] !== host) { host = ids[0]; if (h.onHost) h.onHost(host === me, host); }
        }
        ch.on('broadcast', { event: 'sig' }, function (msg) {
          var m = msg.payload; if (!m || m.to !== me) return;
          var p = ensure(m.from); if (!p.pc) connect(p); var pc = p.pc; if (!pc) return;
          Promise.resolve().then(function () {
            if (m.d.sdp) {
              return pc.setRemoteDescription(m.d.sdp).then(function () {
                if (m.d.sdp.type === 'offer') return pc.createAnswer().then(function (a) { return pc.setLocalDescription(a); }).then(function () { sig(p.id, { sdp: pc.localDescription }); });
              });
            }
            if (m.d.c) return pc.addIceCandidate(m.d.c);
          }).catch(function () { /* late or duplicate candidates are harmless */ });
        });
        ch.on('presence', { event: 'sync' }, function () {
          var ps = ch.presenceState(), seen = {};
          Object.keys(ps).forEach(function (id) {
            if (id === me) return; seen[id] = 1;
            var known = players.get(id), before = known && known.aid, p = ensure(id, ps[id][0]);
            if (!p.pc) connect(p);
            if (!p.joined) { p.joined = true; if (h.onJoin) h.onJoin(p); } else if (before !== p.aid && h.onUpdate) h.onUpdate(p);
          });
          players.forEach(function (p, id) { if (!seen[id]) { drop(p); players.delete(id); if (h.onLeave) h.onLeave(p); } });
          elect();
          if (h.onPlayers) h.onPlayers(players);
        });
        // relay fallback (slower) for peers without a direct connection
        ch.on('broadcast', { event: 's' }, function (msg) { var d = msg.payload; if (!d || d.i === me) return; var p = ensure(d.i); if (!p.p2p) onState(p, d.s); });
        ch.on('broadcast', { event: 'e' }, function (msg) { var d = msg.payload; if (!d || d.i === me) return; var p = ensure(d.i); if (h.onEvent && !(p.dcE && p.dcE.readyState === 'open')) h.onEvent(p, d.n, d.d); });
        function doSend(s) {
          lastSent = performance.now(); lastState = JSON.stringify(s); pendingState = null;
          var needRelay = false;
          players.forEach(function (p) { if (p.dcS && p.dcS.readyState === 'open') { try { p.dcS.send(lastState); } catch (e) { /* closed */ } } else needRelay = true; });
          if (needRelay && lastSent - lastRelay >= RELAY_GAP) { lastRelay = lastSent; ch.send({ type: 'broadcast', event: 's', payload: { i: me, s: s } }); }
        }
        var room = {
          id: roomId, me: me, players: players,
          isHost: function () { return host === me; },
          hostId: function () { return host; },
          send: function (s) {
            var now = performance.now(), js = JSON.stringify(s);
            if (js === lastState && now - lastSent < 1000) return;
            if (now - lastSent >= gap) doSend(s);
            else { pendingState = s; if (!timer) timer = setTimeout(function () { timer = null; if (pendingState) doSend(pendingState); }, gap - (now - lastSent)); }
          },
          emit: function (n, d) {
            var msg = JSON.stringify({ n: n, d: d == null ? null : d }), needRelay = false;
            players.forEach(function (p) { if (p.dcE && p.dcE.readyState === 'open') { try { p.dcE.send(msg); } catch (e) { /* closed */ } } else needRelay = true; });
            if (needRelay || !players.size) ch.send({ type: 'broadcast', event: 'e', payload: { i: me, n: n, d: d == null ? null : d } });
          },
          stats: function () { var s = { peers: players.size, p2p: 0, relay: 0 }; players.forEach(function (p) { if (p.p2p) s.p2p++; else s.relay++; }); return s; },
          sample: function (id, delay, ai) {
            var p = players.get(id); if (!p || !p.buf.length) return null;
            var t = performance.now() - (delay == null ? (p.p2p ? 100 : 650) : delay), b = p.buf, i = b.length - 1;
            if (t >= b[i].t) return b[i].s; while (i > 0 && b[i - 1].t > t) i--; if (i === 0) return b[0].s;
            var A = b[i - 1], B = b[i], k = (t - A.t) / Math.max(1, B.t - A.t); ai = ai == null ? 3 : ai;
            return A.s.map(function (v, j) { var w = B.s[j]; if (typeof v !== 'number' || typeof w !== 'number') return w; if (j === ai) { var dd = ((w - v + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; return v + dd * k; } return v + (w - v) * k; });
          },
          retrack: function () { ch.track(meta()); },
          leave: function () { closed = true; if (timer) clearTimeout(timer); players.forEach(drop); try { sb.removeChannel(ch); } catch (e) { /* gone */ } if (current === room) current = null; players.clear(); }
        };
        return new Promise(function (res, rej) {
          var done = false;
          ch.subscribe(function (st) {
            if (st === 'SUBSCRIBED') { ch.track(meta()); if (!done) { done = true; current = room; if (h.onHost) h.onHost(true, me); res(room); } }
            else if ((st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') && !done) { done = true; rej(new Error('network')); }
          });
        });
      });
    },
    /** Public profiles (name and avatar) of other players by their account ids. */
    profiles: function (ids) {
      ids = (ids || []).filter(function (x) { return typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x); }).slice(0, 50);
      if (!ids.length) return Promise.resolve([]);
      return fetch(URL + '/rest/v1/rpc/astro_public_profiles', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_ids: ids }) })
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; });
    }
  };
  global.AstroRooms = AstroRooms;
})(typeof window !== 'undefined' ? window : globalThis);
