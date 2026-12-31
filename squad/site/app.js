/* Astro Squad. data.json and history.json hold the recorded history; Astrocade's public API is asked
   once a minute, from the visitor's browser, for the numbers right now. */
(() => {
  "use strict";
  const { esc, full, short, lines, bars, heat, treemap, dots, spark, dayFmt, longFmt } = window.SQ;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const API = "https://astrocade-api-prod.com/v3", GUEST = "guest-00000000-0000-0000-0000-000000000000", SITE = "https://www.astrocade.com";
  const col = (i) => `var(--c${i})`;
  const VIEWS = [["live", "Live"], ["trends", "Trends"], ["versus", "Versus"], ["games", "Games"], ["lists", "Lists"], ["fans", "Fans"], ["records", "Records"]];
  let D, H = null, G = {}, base = {}, opened = 0, lastOk = 0, failing = false, view = "live", arg = "", ticksNow = [], moved = 0;
  const S = { metric: "total", range: "30", from: "real", gsort: "p", gq: "", gwho: "", gshow: 40, launchWho: "all" };

  // ---------------------------------------------------------------- helpers
  const now = () => Math.floor(Date.now() / 1000);
  const sum = (a, f = (x) => x) => a.reduce((s, x) => s + (f(x) || 0), 0);
  const plus = (v, f = full) => (v === null || v === undefined ? "–" : v > 0 ? "+" + f(v) : f(v));
  const pct = (v) => (v === null || !isFinite(v) ? "–" : (v * 100).toFixed(v < 0.0995 ? 1 : 0) + "%");
  const ago = (t) => { const s = Math.max(0, now() - t); return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 86400 * 45 ? `${Math.floor(s / 86400)} d ago` : dateFmt(t); };
  const dateFmt = (t) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "–");
  const span = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 86400 * 2 ? `${(s / 3600).toFixed(s < 36000 ? 1 : 0)} hours` : `${(s / 86400).toFixed(s < 864000 ? 1 : 0)} days`);
  const sized = (u, w) => (u && /cloudfront\.net/.test(u) && !u.includes("?") ? `${u}?width=${w}` : u || "");
  const safe = (u) => (/^https:\/\//.test(u || "") ? u : "");
  const pic = (u, cls, w = 96) => (safe(u) ? `<img class="${cls}" src="${esc(sized(u, w))}" alt="" loading="lazy" decoding="async">` : `<span class="${cls}"></span>`);
  const mine = (i) => D.games.filter((g) => g.c === i);
  const C = (i) => D.creators[i];
  const plays = (i) => C(i).plays;
  const dot = (i) => `<i class="dotc" style="background:${col(i)}"></i>`;
  const name = (i) => `<a class="who" href="#creator/${C(i).key}">${dot(i)}${esc(C(i).name)}</a>`;
  const per1k = (a, b) => (b ? (a / b) * 1000 : 0);
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
  const at = (i, t) => { const h = C(i).hour, k = (t - D.h0) / 3600, a = Math.floor(k); if (a < 0) return h[0]; if (a >= h.length - 1) return h[h.length - 1]; return h[a] === null ? null : h[a] + ((h[a + 1] ?? h[a]) - h[a]) * (k - a); };
  const today = (i) => { const m = D.days[D.days.length - 1], a = at(i, m); return a === null ? null : Math.max(0, plays(i) - a); };
  const yesterdaySoFar = (i) => { const d = D.days, m = d[d.length - 2]; if (!m) return null; const a = at(i, m), b = at(i, now() - 86400); return a === null || b === null ? null : Math.max(0, b - a); };
  const section = (title, note, body, cls = "") => `<section class="sec ${cls}"><header><h2>${title}</h2>${note ? `<p>${note}</p>` : ""}</header>${body}</section>`;
  const seg = (key, opts, cur) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button type="button" data-set="${key}" data-v="${v}" aria-pressed="${v === cur}">${l}</button>`).join("")}</div>`;
  const legend = (idx = [0, 1, 2, 3]) => `<div class="legend">${idx.map((i) => name(i)).join("")}</div>`;

  // numbers that keep moving: <span data-n="key">; setN animates to the new value
  const shown = {};
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const N = (key, v, f = "full") => { shown[key] = v; return `<span data-n="${key}" data-f="${f}">${f === "short" ? short(v) : f === "plus" ? plus(v) : full(v)}</span>`; };
  function setN(key, v) {
    const a = shown[key];
    if (a === v || v === null || v === undefined) return;
    shown[key] = v;
    $$(`[data-n="${key}"]`).forEach((el) => {
      const f = el.dataset.f === "short" ? short : el.dataset.f === "plus" ? plus : full, t0 = performance.now();
      if (calm || a === undefined || a === null) { el.textContent = f(v); return; }
      const go = (t) => { const k = Math.min(1, (t - t0) / 1100), e = 1 - (1 - k) ** 3; el.textContent = f(a + (v - a) * e); if (k < 1 && el.isConnected) requestAnimationFrame(go); };
      requestAnimationFrame(go);
    });
  }

  // ---------------------------------------------------------------- live numbers
  const get = async (path) => { const r = await fetch(API + path, { headers: { Authorization: GUEST, Accept: "application/json" }, cache: "no-store" }); if (!r.ok) throw new Error(r.status); return r.json(); };
  async function poll() {
    if (document.hidden) return;
    const res = await Promise.allSettled(D.creators.map((c) => get(`/games?pageSize=1000&returnDraftGameData=false&sortBy=popular&view=profile&userId=${encodeURIComponent(c.id)}`)));
    const fresh = [];
    let ok = 0;
    res.forEach((r, i) => {
      if (r.status !== "fulfilled" || !(r.value.games || []).length) return;
      ok++;
      const c = C(i);
      let delta = 0;
      r.value.games.filter((g) => g.isPublic).forEach((g) => {
        let x = G[g.gameId];
        const p = +g.plays || 0;
        if (!x) {
          x = G[g.gameId] = { id: g.gameId, c: i, t: g.title || "Untitled", d: (g.description || "").slice(0, 400), th: g.thumbnailUrl, p: 0, l: 0, s: 0, m: 0, r: 0, rx: g.isRemix ? 1 : 0, lb: g.hasLeaderboard ? 1 : 0, fp: +g.firstPublishedTimestamp || +g.createdAt || now(), lp: +g.lastPublishedTimestamp || now(), h1: null, d1: 0, d7: 0, d30: 0, l7: 0, rank: null };
          D.games.push(x);
          D.events.unshift({ k: "new", t: x.fp, g: x.id, c: i });
        }
        const up = Math.max(0, p - x.p);
        if (up) { delta += up; fresh.push({ id: x.id, up }); ["d1", "d7", "d30"].forEach((k) => { if (x[k] !== null) x[k] += up; }); x.p = p; }
        x.l = +g.likeCount || x.l; x.s = +g.shares || x.s; x.m = +g.commentsCount || x.m; x.r = +g.remixCount || x.r; x.t = g.title || x.t; x.th = g.thumbnailUrl || x.th;
      });
      const g0 = r.value.games[0];
      c.plays += delta;
      ["d1", "d7", "d30"].forEach((k) => { if (c[k] !== null) c[k] += delta; });
      if (+g0.ownerFollowerCount) c.followers = +g0.ownerFollowerCount;
      ["likes:l", "shares:s", "comments:m", "remixes:r"].forEach((k) => { const [a, b] = k.split(":"); c[a] = sum(mine(i), (g) => g[b]); });
      c.games = mine(i).length;
    });
    failing = ok === 0;
    if (ok) {
      if (!lastOk) base = Object.fromEntries(D.creators.map((c, i) => [i, plays(i)]));  // the first answer only catches up with the snapshot
      else { moved += sum(fresh, (f) => f.up); if (fresh.length) ticksNow = fresh.sort((a, b) => b.up - a.up).concat(ticksNow).slice(0, 6); }
      lastOk = now();
      D.games.sort((a, b) => b.p - a.p);
      paint();
    }
    status();
  }
  function status() {
    const el = $("#status");
    el.className = "status " + (failing ? "off" : lastOk ? "on" : "");
    el.textContent = failing ? `Live numbers unavailable, showing ${ago(D.generated)}` : lastOk ? (now() - lastOk < 8 ? "Live" : `Live, ${now() - lastOk} s ago`) : "Connecting";
  }
  function paint() {
    setN("total", sum(D.creators, (c) => c.plays));
    D.creators.forEach((c, i) => { setN("p" + i, c.plays); setN("t" + i, today(i)); setN("f" + i, c.followers); });
    setN("since", moved);
    const box = $("#justNow");
    if (box) box.innerHTML = justNow();
    const tb = $("#todayBars");
    if (tb) tb.innerHTML = todayBars();
  }

  // ---------------------------------------------------------------- Live
  function towers() {
    const top = Math.max(...D.creators.map((c) => c.plays)), order = [0, 1, 2, 3];
    return `<div class="towers">${order.map((i) => {
      const c = C(i), gs = mine(i), share = c.plays / top, big = gs.slice(0, 14), rest = sum(gs.slice(14), (g) => g.p);
      return `<div class="lane" style="--c:${col(i)}">
        <a class="lane-head" href="#creator/${c.key}">${pic(c.avatar, "ava", 160)}<strong>${esc(c.name)}</strong><b class="big">${N("p" + i, c.plays, innerWidth < 700 ? "short" : "full")}</b><span class="up">${N("t" + i, today(i), "plus")} today</span></a>
        <div class="tower" style="height:calc(var(--tower) * ${share.toFixed(4)})">${rest ? `<span class="slab rest" style="flex:${rest}" title="${gs.length - 14} more games, ${full(rest)} plays"></span>` : ""}${big.slice().reverse().map((g) => { const part = g.p / top, tall = part > (innerWidth < 700 ? 0.05 : 0.042), cover = part > 0.03; return `<button type="button" class="slab ${part < (innerWidth < 700 ? 0.1 : 0.07) ? "one" : ""}" style="flex:${g.p}${cover && safe(g.th) ? `;--img:url('${esc(sized(g.th, 200)).replace(/[()\\]/g, encodeURIComponent)}')` : ""}" data-game="${g.id}" title="${esc(g.t)}, ${full(g.p)} plays" aria-label="${esc(g.t)}, ${full(g.p)} plays">${tall ? `<span>${esc(g.t)}</span>` : ""}</button>`; }).join("")}</div>
      </div>`;
    }).join("")}</div>`;
  }
  const justNow = () => (ticksNow.length ? ticksNow.map((x) => { const g = G[x.id]; return `<button type="button" class="tick" data-game="${g.id}">${dot(g.c)}<b>+${full(x.up)}</b> ${esc(g.t)}</button>`; }).join("") : `<span class="muted">New plays show up here as Astrocade counts them. It is checked every minute.</span>`);
  function todayBars() {
    const t = D.creators.map((_, i) => today(i) || 0), y = D.creators.map((_, i) => yesterdaySoFar(i)), hi = Math.max(1, ...t, ...y.map((v) => v || 0));
    return D.creators.map((_, i) => i).sort((a, b) => t[b] - t[a]).map((i) => `<div class="tb">${name(i)}<div class="tb-bar"><i style="width:${(t[i] / hi) * 100}%;background:${col(i)}"></i>${y[i] !== null ? `<u style="left:${Math.min(99.5, (y[i] / hi) * 100)}%"></u>` : ""}</div><b>${plus(t[i])}</b><span class="muted">${y[i] ? `${t[i] >= y[i] ? "+" : "−"}${Math.abs(Math.round((t[i] / y[i] - 1) * 100))}%` : "–"}</span></div>`).join("");
  }
  const ICON = { new: "New", update: "Update", plays: "Milestone", total: "Milestone", followers: "Fans", chart: "List", title: "Renamed", thumb: "New cover" };
  function eventText(e) {
    const g = e.g && G[e.g], t = g ? `<button type="button" class="lnk" data-game="${g.id}">${esc(g.t)}</button>` : "", who = `<a class="lnk" href="#creator/${C(e.c).key}">${esc(C(e.c).name)}</a>`;
    if (e.k === "new") return `${who} published ${t}`;
    if (e.k === "update") return `${who} updated ${t}`;
    if (e.k === "plays") return `${t} passed ${short(e.v)} plays`;
    if (e.k === "total") return `${who} passed ${short(e.v)} total plays`;
    if (e.k === "followers") return `${who} passed ${full(e.v)} followers`;
    if (e.k === "chart") return `${t} appeared in ${esc(e.v)}`;
    if (e.k === "title") return `${who} renamed “${esc(e.v)}” to “${esc(e.w)}”`;
    return `${t} got a new cover`;
  }
  /* the same kind of thing by the same creator within three hours becomes one line */
  function grouped(list) {
    const out = [];
    list.forEach((e) => {
      const p = ["new", "update", "thumb", "chart"].includes(e.k) && out.slice(-6).find((x) => x.k === e.k && x.c === e.c && x.t - e.t < 10800);
      if (p) { if (!p.all.some((x) => x.g === e.g)) p.all.push(e); } else out.push({ ...e, all: [e] });
    });
    return out;
  }
  function groupText(e) {
    if (e.all.length < 3) return e.all.length === 1 ? eventText(e) : eventText(e) + ", and " + `<button type="button" class="lnk" data-game="${e.all[1].g}">${esc((G[e.all[1].g] || {}).t)}</button>`;
    const n = e.all.length, verb = { new: `published ${n} games`, update: `updated ${n} games`, thumb: `gave ${n} games a new cover`, chart: `appeared in lists with ${n} games` }[e.k];
    return `<a class="lnk" href="#creator/${C(e.c).key}">${esc(C(e.c).name)}</a> ${verb}: ${e.all.slice(0, 4).map((x) => `<button type="button" class="lnk soft" data-game="${x.g}">${esc((G[x.g] || {}).t)}</button>`).join(", ")}${n > 4 ? ` and ${n - 4} more` : ""}`;
  }
  const feed = (list) => `<ol class="feed">${list.map((e) => `<li style="--c:${col(e.c)}"><span class="tag">${ICON[e.k]}</span><p>${groupText(e)}</p><time>${ago(e.t)}</time></li>`).join("")}</ol>`;
  const STEPS = [1e3, 5e3, 1e4, 25e3, 5e4, 1e5, 25e4, 5e5, 1e6, 15e5, 2e6, 3e6, 5e6, 1e7];
  function nextUp() {
    const out = [];
    D.creators.forEach((c, i) => {
      const st = c.plays >= 1e6 ? 1e6 : 25e4, n = Math.ceil((c.plays + 1) / st) * st, r = (c.d7 || 0) / 7;
      if (r > 0) out.push({ who: i, big: 1, label: `${esc(c.name)} reaches ${short(n)} total plays`, k: 1 - (n - c.plays) / st, d: (n - c.plays) / r, left: n - c.plays });
    });
    const gs = [];
    D.games.forEach((g) => { const r = (g.d7 || 0) / 7, n = STEPS.find((s) => s > g.p); if (r > 0 && n && n >= 1e4) { const d = (n - g.p) / r, prev = [...STEPS].reverse().find((s) => s <= g.p) || 0; if (d < 60) gs.push({ who: g.c, g, label: `<button type="button" class="lnk" data-game="${g.id}">${esc(g.t)}</button> reaches ${short(n)}`, k: (g.p - prev) / (n - prev), d, left: n - g.p }); } });
    gs.sort((a, b) => a.d - b.d);
    const cnt = {}, pick = gs.filter((x) => (cnt[x.who] = (cnt[x.who] || 0) + 1) <= 2).slice(0, 6);
    return out.sort((a, b) => a.d - b.d).concat(pick).map((x) => `<li style="--c:${col(x.who)}"><p>${x.label}</p><div class="meter"><i style="width:${Math.max(2, x.k * 100)}%"></i></div><span>${full(x.left)} to go</span><b>${x.d < 1 ? "today or tomorrow" : x.d > 365 ? "more than a year" : `about ${Math.round(x.d)} day${Math.round(x.d) === 1 ? "" : "s"}`}</b></li>`).join("");
  }
  function chase() {
    const o = D.creators.map((c, i) => i).sort((a, b) => plays(b) - plays(a)), rows = [];
    for (let k = 1; k < o.length; k++) {
      const a = o[k], b = o[k - 1], gap = plays(b) - plays(a), ra = (C(a).d7 || 0) / 7, rb = (C(b).d7 || 0) / 7, d = ra > rb ? gap / (ra - rb) : null;
      rows.push(`<li>${name(a)}<span class="muted">is ${short(gap)} behind</span>${name(b)}<b>${d === null ? `and falls ${short(rb - ra)} further behind a day` : d > 1500 ? "and is closing in very slowly" : `and passes in about ${Math.round(d)} days at this pace`}</b></li>`);
    }
    return rows.join("");
  }
  const gameRow = (g, i, val, sub, extra = "") => `<button type="button" class="grow" data-game="${g.id}"><span class="no">${i}</span>${pic(g.th, "thumb", 120)}<span class="gt"><b>${esc(g.t)}</b><small>${dot(g.c)}${esc(C(g.c).name)}</small></span>${extra}<span class="gv"><b>${val}</b><small>${sub}</small></span></button>`;
  function live() {
    const hot = [...D.games].filter((g) => g.d1).sort((a, b) => b.d1 - a.d1).slice(0, 8), a = D.creators;
    return `<section class="hero"><div class="hero-t"><h1>${N("total", sum(a, (c) => c.plays))}</h1><p>plays on ${full(D.games.length)} games by four creators. Each tower is built from its creator’s games, and every slab is as tall as its plays. Tap one.</p></div>${towers()}</section>
      <section class="now"><p class="now-h"><b>${N("since", moved, "plus")}</b> since you opened this page</p><div id="justNow">${justNow()}</div></section>
      <div class="two">${section("Today", "Plays since midnight in Berlin. The line marks yesterday at this time.", `<div class="tbs" id="todayBars">${todayBars()}</div>`)}${section("The chase", "From the average of the last 7 days.", `<ul class="chase">${chase()}</ul>`)}</div>
      <div class="two">${section("Hottest games", "Most new plays in the last 24 hours.", `<div class="glist">${hot.map((g, i) => gameRow(g, i + 1, plus(g.d1), short(g.p) + " total")).join("") || `<p class="none">No growth recorded in the last 24 hours.</p>`}</div>`)}${section("Next milestones", "If the last 7 days continue.", `<ul class="next">${nextUp()}</ul>`)}</div>
      ${section("What happened", "New games, updates, milestones and category lists.", feed(grouped(D.events).slice(0, 20)) + `<button type="button" class="more" id="moreFeed">Show more</button>`)}`;
  }

  // ---------------------------------------------------------------- Trends
  function trendData() {
    const m = S.metric, all = S.range === "all", days = all ? 9999 : +S.range;
    if (m === "total" && (days <= 7)) {
      const n = Math.min(D.creators[0].hour.length, days * 24 + 1), from = D.creators[0].hour.length - n;
      return { x: Array.from({ length: n }, (_, k) => D.h0 + (from + k) * 3600), v: D.creators.map((c) => c.hour.slice(from)), hourly: days <= 1 };
    }
    if (m === "hourly") {
      const n = Math.min(D.creators[0].hour.length - 1, (all ? 14 : Math.min(days, 14)) * 24), L = D.creators[0].hour.length;
      return { x: Array.from({ length: n }, (_, k) => D.h0 + (L - n + k) * 3600), v: D.creators.map((c) => Array.from({ length: n }, (_, k) => { const a = c.hour[L - n + k - 1], b = c.hour[L - n + k]; return a === null || b === null || a === undefined ? null : b - a; })), hourly: days <= 1, zero: true };
    }
    const k = Math.max(0, D.days.length - Math.max(2, days)), src = { total: "day", gain: "gain", followers: "day_followers", lists: "day_charts" }[m];
    let x = D.days.slice(k), v = D.creators.map((c) => c[src].slice(k));
    if (m === "gain" && x.length > 2) { x = x.slice(0, -1); v = v.map((a) => a.slice(0, -1)); }  // today is not over yet
    return { x, v, zero: m !== "total" && m !== "followers" };
  }
  function drawTrend() {
    const t = trendData(), rel = S.from === "start" && ["total", "followers"].includes(S.metric);
    const v = rel ? t.v.map((a) => { const f = a.find((x) => x !== null); return a.map((x) => (x === null ? null : x - f)); }) : t.v;
    lines($("#trend"), { x: t.x, series: D.creators.map((c, i) => ({ name: c.name, color: col(i), v: v[i] })), h: innerWidth < 700 ? 300 : 400, zero: t.zero || rel, hourly: t.hourly, label: "Trend of the four creators" });
    const last = (a) => a[a.length - 1], first = (a) => a.find((x) => x !== null);
    $("#trendTable").innerHTML = `<table><thead><tr><th>Creator</th><th>Start</th><th>End</th><th>Change</th></tr></thead><tbody>${D.creators.map((c, i) => `<tr><td>${name(i)}</td><td>${full(first(t.v[i]))}</td><td>${full(last(t.v[i]))}</td><td>${plus(last(t.v[i]) - first(t.v[i]))}</td></tr>`).join("")}</tbody></table>`;
  }
  function calendar(i) {
    const a = D.activity[i], end = new Date(), startD = new Date(end.getTime() - 26 * 7 * 864e5), cells = [];
    startD.setDate(startD.getDate() - ((startD.getDay() + 6) % 7));
    for (let d = new Date(startD); d <= end; d.setDate(d.getDate() + 1)) { const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`, n = a[k] || 0; cells.push(`<i title="${k}: ${n} published or updated" style="background:color-mix(in srgb, ${col(i)} ${n ? Math.min(100, 28 + n * 18) : 0}%, var(--sunk))"></i>`); }
    return `<div class="cal">${cells.join("")}</div>`;
  }
  function trends() {
    return section("How it is going", "", `<div class="controls">${seg("metric", [["total", "Total plays"], ["gain", "Plays per day"], ["hourly", "Plays per hour"], ["followers", "Followers"], ["lists", "Places in lists"]], S.metric)}${seg("range", [["1", "24 hours"], ["7", "7 days"], ["30", "30 days"], ["all", "Everything"]], S.range)}${["total", "followers"].includes(S.metric) ? seg("from", [["real", "Real totals"], ["start", "Growth only"]], S.from) : ""}</div>${legend()}<div class="chart" id="trend"></div><details class="tbl"><summary>Show as a table</summary><div id="trendTable"></div></details>`, "wide")
      + section("Every day, together", "New plays per day of the whole squad, stacked.", `${legend()}<div class="chart" id="dayStack"></div>`, "wide")
      + section("When people play", "Average plays an hour by weekday and time, Berlin time. Stronger colour means more plays.", `<div class="four">${D.creators.map((c, i) => `<div><h3>${name(i)}</h3><div id="heat${i}"></div></div>`).join("")}</div>`, "wide")
      + section("Game launches compared", "The strongest starts that were recorded from day one. All curves share one scale, up to 45 days.", `<div class="controls">${seg("launchWho", [["all", "All four"]].concat(D.creators.map((c, i) => [String(i), esc(c.name)])), S.launchWho)}</div><div class="chart" id="launches"></div>`, "wide")
      + section("Working days", "Games published or updated per day in the last half year. Updates are only known since the tracking started.", `<div class="four">${D.creators.map((c, i) => `<div><h3>${name(i)}</h3>${calendar(i)}<p class="muted">${full(sum(Object.values(D.activity[i])))} recorded</p></div>`).join("")}</div>`, "wide");
  }
  function trendsAfter() {
    drawTrend();
    bars($("#dayStack"), { x: D.days, series: D.creators.map((c, i) => ({ name: c.name, color: col(i), v: c.gain })), h: 280, label: "New plays per day" });
    D.creators.forEach((c, i) => heat($("#heat" + i), c.heat, col(i)));
    drawLaunches();
  }
  async function drawLaunches() {
    await history();
    const el = $("#launches");
    if (!el) return;
    const ids = Object.keys(H.launch).filter((id) => G[id] && H.launch[id].length > 3 && (S.launchWho === "all" || G[id].c === +S.launchWho)), at7 = (id) => H.launch[id][Math.min(7, H.launch[id].length - 1)] || 0;
    const pick = [], cnt = {};
    ids.sort((a, b) => at7(b) - at7(a)).forEach((id) => { const c = G[id].c; cnt[c] = (cnt[c] || 0) + 1; if (cnt[c] <= (S.launchWho === "all" ? 2 : 5)) pick.push(id); });
    if (!pick.length) { el.innerHTML = `<p class="none">No launch has been recorded from day one yet.</p>`; return; }
    const n = Math.max(...pick.map((id) => H.launch[id].length)), hi = Math.max(...pick.flatMap((id) => H.launch[id]));
    el.innerHTML = `<div class="launch">${pick.map((id) => { const g = G[id], v = H.launch[id]; return `<button type="button" data-game="${id}"><span class="gt"><b>${esc(g.t)}</b><small>${dot(g.c)}${esc(C(g.c).name)}, ${dateFmt(g.fp)}</small></span><svg viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true"><polyline vector-effect="non-scaling-stroke" points="${v.map((y, k) => `${(k / Math.max(1, n - 1)) * 200},${58 - (y / hi) * 56}`).join(" ")}" fill="none" stroke="${col(g.c)}" stroke-width="2.5"/></svg><span class="lv"><span>Day 1 <b>${short(v[1])}</b></span><span>Day 7 <b>${v.length > 7 ? short(v[7]) : "–"}</b></span><span>Day 30 <b>${v.length > 30 ? short(v[30]) : "–"}</b></span></span></button>`; }).join("")}</div>`;
  }

  // ---------------------------------------------------------------- Versus
  function metrics() {
    const m30 = now() - 30 * 86400, g = D.creators.map((_, i) => mine(i)), c = D.creators, n = (f) => c.map((x, i) => f(x, g[i], i));
    const df = (x) => { const a = x.day_followers, k = Math.max(0, a.length - 31); return a[k] === null ? null : x.followers - a[k]; };
    return [
      ["Plays", [["Total plays", n((x) => x.plays), full], ["Today so far", n((x, _, i) => today(i)), plus], ["Last 7 days", n((x) => x.d7), plus], ["Last 30 days", n((x) => x.d30), plus], ["Best day", n((x) => x.best_day && x.best_day.v), plus], ["Best hour", n((x) => x.best_hour && x.best_hour.v), plus], ["Place among all creators", n((x) => x.rank), (v) => "#" + full(v), -1]]],
      ["Games", [["Public games", n((x, a) => a.length), full], ["Plays per game", n((x, a) => x.plays / a.length), full], ["Typical game (median)", n((x, a) => median(a.map((y) => y.p))), full], ["Games over 10K", n((x, a) => a.filter((y) => y.p >= 1e4).length), full], ["Games over 100K", n((x, a) => a.filter((y) => y.p >= 1e5).length), full], ["Games over 1M", n((x, a) => a.filter((y) => y.p >= 1e6).length), full], ["Hit rate (over 100K)", n((x, a) => a.filter((y) => y.p >= 1e5).length / a.length), pct], ["Published in 30 days", n((x, a) => a.filter((y) => y.fp > m30).length), full], ["Biggest game", n((x, a) => a[0] && a[0].p), full], ["Share of plays from the biggest game", n((x, a) => a[0].p / x.plays), pct, -1]]],
      ["Love", [["Likes", n((x) => x.likes), full], ["Likes per 1,000 plays", n((x) => per1k(x.likes, x.plays)), (v) => v.toFixed(1)], ["Shares", n((x) => x.shares), full], ["Shares per 1,000 plays", n((x) => per1k(x.shares, x.plays)), (v) => v.toFixed(1)], ["Comments", n((x) => x.comments), full], ["Comments per 1,000 plays", n((x) => per1k(x.comments, x.plays)), (v) => v.toFixed(2)], ["Comments with praise", n((x) => x.talk.rated ? x.talk.good / x.talk.rated : null), pct], ["Remixed by others", n((x) => x.remixes), full]]],
      ["Fans", [["Followers", n((x) => x.followers), full], ["New followers in 30 days", n(df), plus], ["Place among all creators", n((x) => x.follower_rank), (v) => "#" + full(v), -1], ["Followers per 100K plays", n((x) => (x.followers / x.plays) * 1e5), (v) => v.toFixed(1)], ["Friends", n((x) => x.friends), full]]],
      ["Category lists", [["Places right now", n((x, _, i) => D.cats.filter((k) => k.c === i && k.now).length), full], ["Hours in lists, ever recorded", n((x, _, i) => sum(D.cats.filter((k) => k.c === i), (k) => k.hours)), full], ["Different games in lists", n((x, _, i) => new Set(D.cats.filter((k) => k.c === i).map((k) => k.g)).size), full], ["Best place", n((x, _, i) => { const b = D.cats.filter((k) => k.c === i).map((k) => k.best); return b.length ? Math.min(...b) : null; }), (v) => "#" + v, -1]]],
    ];
  }
  const winners = (v, dir) => { const ok = v.filter((x) => x !== null && x !== undefined && isFinite(x)); if (!ok.length) return []; const b = dir === -1 ? Math.min(...ok) : Math.max(...ok), w = v.map((x, i) => (x === b ? i : -1)).filter((i) => i >= 0); return w.length > 2 ? [] : w; };
  function versus() {
    const M = metrics(), crowns = [0, 0, 0, 0];
    M.forEach(([, rows]) => rows.forEach((r) => winners(r[1], r[3]).forEach((i) => crowns[i]++)));
    const order = [0, 1, 2, 3].sort((a, b) => crowns[b] - crowns[a]);
    return section("Who leads where", `${sum(M, (m) => m[1].length)} comparisons. The filled number is the best of the four.`, `<div class="crowns">${order.map((i) => `<div style="--c:${col(i)}">${pic(C(i).avatar, "ava", 120)}<b>${crowns[i]}</b><span>${esc(C(i).name)}</span></div>`).join("")}</div>
      <div class="vs"><div class="vs-head"><span></span>${D.creators.map((c, i) => `<a href="#creator/${c.key}">${dot(i)}<span>${esc(c.name)}</span></a>`).join("")}</div>${M.map(([t, rows]) => `<h3>${t}</h3>${rows.map(([l, v, f, dir]) => { const w = winners(v, dir); return `<div class="vs-row"><span class="vs-l">${l}</span>${v.map((x, i) => `<span class="vs-v ${w.includes(i) ? "win" : ""}" style="--c:${col(i)}" title="${esc(C(i).name)}">${x === null || x === undefined || !isFinite(x) ? "–" : innerWidth < 700 && f === full ? short(x) : innerWidth < 700 && f === plus ? plus(x, short) : f(x)}</span>`).join("")}</div>`; }).join("")}`).join("")}</div>`, "wide")
      + section("Loved or just played?", "Every game with at least 1,000 plays. Further right means more plays, higher means more likes per 1,000 plays.", `${legend()}<div class="chart" id="scatter"></div>`, "wide")
      + section("How many hits?", "Games by size.", `<div class="ladder">${ladder()}</div>`, "wide");
  }
  function ladder() {
    const B = [[0, 1e3, "Under 1K"], [1e3, 1e4, "1K to 10K"], [1e4, 1e5, "10K to 100K"], [1e5, 1e6, "100K to 1M"], [1e6, 1e12, "Over 1M"]], n = B.map(([a, b]) => D.creators.map((_, i) => mine(i).filter((g) => g.p >= a && g.p < b).length)), hi = Math.max(...n.flat());
    return B.map((b, k) => `<div><h3>${b[2]}</h3>${n[k].map((v, i) => `<div class="lb-row"><span class="lb-n">${esc(C(i).name)}</span><span class="lb-b"><i style="width:${(v / hi) * 100}%;background:${col(i)}"></i></span><b>${v}</b></div>`).join("")}</div>`).join("");
  }
  const versusAfter = () => dots($("#scatter"), D.games.filter((g) => g.p >= 1000).map((g) => ({ id: g.id, x: g.p, y: per1k(g.l, g.p), color: col(g.c), name: g.t, who: C(g.c).name })), { yl: "Likes per 1,000 plays", h: innerWidth < 700 ? 320 : 420, label: "Games by plays and likes per 1,000 plays" });

  // ---------------------------------------------------------------- Games
  const SORTS = [["p", "Most plays"], ["d1", "Last 24 hours"], ["d7", "Last 7 days"], ["d30", "Last 30 days"], ["l", "Most likes"], ["lr", "Best like rate"], ["s", "Most shares"], ["m", "Most comments"], ["r", "Most remixed"], ["pd", "Plays per day since release"], ["fp", "Newest"], ["old", "Oldest"], ["lp", "Last updated"], ["t", "Name"]];
  const rate = (g) => (g.p >= 1000 ? per1k(g.l, g.p) : -1), perDay = (g) => g.p / Math.max(1, (now() - g.fp) / 86400);
  function gameList() {
    const q = S.gq.trim().toLowerCase(), k = S.gsort;
    const val = { lr: rate, pd: perDay, old: (g) => -g.fp }[k] || ((g) => g[k]);
    const rows = D.games.filter((g) => (S.gwho === "" || g.c === +S.gwho) && (!q || (g.t + " " + g.d).toLowerCase().includes(q))).sort((a, b) => (k === "t" ? a.t.localeCompare(b.t) : (val(b) ?? -1) - (val(a) ?? -1)));
    const show = { p: (g) => [full(g.p), plus(g.d1, short) + " in 24 h"], d1: (g) => [plus(g.d1), short(g.p) + " total"], d7: (g) => [plus(g.d7), short(g.p) + " total"], d30: (g) => [plus(g.d30), short(g.p) + " total"], l: (g) => [full(g.l), short(g.p) + " plays"], lr: (g) => [g.p >= 1000 ? rate(g).toFixed(1) : "–", "likes per 1,000 plays"], s: (g) => [full(g.s), short(g.p) + " plays"], m: (g) => [full(g.m), short(g.p) + " plays"], r: (g) => [full(g.r), short(g.p) + " plays"], pd: (g) => [full(perDay(g)), short(g.p) + " plays"], fp: (g) => [dateFmt(g.fp), short(g.p) + " plays"], old: (g) => [dateFmt(g.fp), short(g.p) + " plays"], lp: (g) => [ago(g.lp), short(g.p) + " plays"], t: (g) => [full(g.p), "plays"] }[k];
    $("#gCount").textContent = `${full(rows.length)} game${rows.length === 1 ? "" : "s"}, ${short(sum(rows, (g) => g.p))} plays`;
    $("#gList").innerHTML = rows.slice(0, S.gshow).map((g, i) => { const [a, b] = show(g); return gameRow(g, i + 1, a, b, H && H.games[g.id] ? spark(H.games[g.id].d.slice(-30), col(g.c)) : `<span class="spark"></span>`); }).join("") || `<p class="none">No game matches “${esc(S.gq)}”. Try a shorter word.</p>`;
    $("#gMore").hidden = rows.length <= S.gshow;
  }
  const treeItems = (gs) => gs.filter((g) => g.p > 0).map((g) => ({ id: g.id, v: g.p, name: g.t, who: C(g.c).name, color: col(g.c) }));
  const games = () => section("All plays on one page", "Every rectangle is a game, sized by its plays. Tap one to open it.", `${legend()}<div id="tree"></div>`, "wide")
    + section("Find a game", "", `<div class="controls"><input id="gq" type="search" placeholder="Search ${D.games.length} games" value="${esc(S.gq)}" aria-label="Search games"><select id="gsort" aria-label="Sort games">${SORTS.map(([v, l]) => `<option value="${v}" ${v === S.gsort ? "selected" : ""}>${l}</option>`).join("")}</select>${seg("gwho", [["", "All four"]].concat(D.creators.map((c, i) => [String(i), esc(c.name)])), S.gwho)}</div><p class="muted" id="gCount"></p><div class="glist two-col" id="gList"></div><button type="button" class="more" id="gMore">Show more games</button>`, "wide");
  function gamesAfter() {
    treemap($("#tree"), treeItems(D.games), { h: innerWidth < 700 ? 520 : 560, label: "All games by plays" });
    gameList();
    history().then(() => view === "games" && gameList());
    $("#gq").oninput = (e) => { S.gq = e.target.value; S.gshow = 40; gameList(); };
    $("#gsort").onchange = (e) => { S.gsort = e.target.value; S.gshow = 40; gameList(); };
    $("#gMore").onclick = () => { S.gshow += 60; gameList(); };
  }

  // ---------------------------------------------------------------- Lists
  function lists() {
    const cur = D.cats.filter((x) => x.now && G[x.g]).sort((a, b) => a.now - b.now), by = {};
    cur.forEach((x) => (by[x.label] = by[x.label] || []).push(x));
    const hours = [...D.cats].filter((x) => G[x.g]).sort((a, b) => b.hours - a.hours).slice(0, 12), hi = hours[0] ? hours[0].hours : 1;
    return section("In Astrocade’s lists right now", `Astrocade shows games in category lists such as Players’ Choice. These ${cur.length} places belong to the squad, out of ${full(sum(Object.values(D.live_cats)))} in ${Object.keys(D.live_cats).length} lists.`, cur.length ? `<div class="lists">${Object.entries(by).sort((a, b) => b[1].length - a[1].length || a[1][0].now - b[1][0].now).map(([l, xs]) => `<div><h3>${esc(l)}</h3>${xs.map((x) => `<button type="button" class="place" data-game="${x.g}"><b>${x.now}</b>${pic(G[x.g].th, "thumb", 96)}<span>${esc(G[x.g].t)}<small>${dot(x.c)}${esc(C(x.c).name)}</small></span></button>`).join("")}</div>`).join("")}</div>` : `<p class="none">None of the four is in a category list at the moment.</p>`, "wide")
      + section("Places per day", "How many different places each creator’s games had on a day.", `${legend()}<div class="chart" id="listDays"></div>`, "wide")
      + section("Longest stays", "Hours a game was seen in one list.", `<div class="stays">${hours.map((x) => `<button type="button" data-game="${x.g}"><span class="gt"><b>${esc(G[x.g].t)}</b><small>${esc(x.label)}, best place ${x.best}</small></span><span class="lb-b"><i style="width:${(x.hours / hi) * 100}%;background:${col(x.c)}"></i></span><b>${full(x.hours)} h</b></button>`).join("") || `<p class="none">Nothing recorded yet.</p>`}</div>`, "wide");
  }
  const listsAfter = () => { const k = Math.max(0, D.days.findIndex((_, j) => D.creators.some((c) => c.day_charts[j]))); bars($("#listDays"), { x: D.days.slice(k), series: D.creators.map((c, i) => ({ name: c.name, color: col(i), v: c.day_charts.slice(k) })), h: 240, label: "Places in category lists per day" }); };

  // ---------------------------------------------------------------- Fans
  let LN; try { LN = new Intl.DisplayNames(["en"], { type: "language" }); } catch (e) { LN = null; }
  const lang = (c) => { if (c === "?") return "Emoji or unclear"; try { return LN ? LN.of(c) : c; } catch (e) { return c; } };
  function talk(i, wide) {
    const t = C(i).talk, known = t.langs, hi = known.length ? known[0][1] : 1, wh = t.words.length ? t.words[0][1] : 1;
    if (!t.read) return `<p class="none">No comments read yet.</p>`;
    return `<div class="talk"><p class="talk-n"><b>${full(t.read)}</b> comments read. In the languages the word check understands, ${pct(t.good / t.rated)} contain praise, ${pct(t.bad / t.rated)} complain and ${pct(t.ask / t.rated)} ask for something.</p>
      <div><h4>Languages</h4>${known.slice(0, wide ? 10 : 6).map(([l, n]) => `<div class="lb-row"><span class="lb-n">${esc(lang(l))}</span><span class="lb-b"><i style="width:${(n / hi) * 100}%;background:${col(i)}"></i></span><b>${pct(n / t.read)}</b></div>`).join("")}</div>
      <div><h4>Favourite emoji</h4><p class="emoji">${t.emoji.slice(0, 10).map(([e, n]) => `<span title="${n} times">${esc(e)}</span>`).join("")}</p></div>
      <div><h4>Words they use</h4><p class="words">${t.words.slice(0, wide ? 28 : 18).map(([w, n]) => `<span dir="auto" title="${n} comments" style="font-size:${(0.85 + 1.1 * Math.sqrt(n / wh)).toFixed(2)}rem">${esc(w)}</span>`).join(" ")}</p></div>
      ${t.quotes.length ? `<div><h4>Liked the most</h4>${t.quotes.slice(0, wide ? 4 : 2).map((q) => `<blockquote style="--c:${col(i)}"><p>${esc(q.text)}</p><footer>on <button type="button" class="lnk" data-game="${q.game}">${esc((G[q.game] || {}).t || "a game")}</button>, ${full(q.likes)} likes</footer></blockquote>`).join("")}</div>` : ""}</div>`;
  }
  function fans() {
    const o = D.audience.overlap, f = D.audience.follows, u = D.audience.union, b = D.audience.by_count;
    const matrix = `<div class="matrix"><span></span>${D.creators.map((c, i) => `<b>${dot(i)}<span>${esc(c.name)}</span></b>`).join("")}${D.creators.map((c, i) => `<b class="ml">${dot(i)}<span>${esc(c.name)}</span></b>${D.creators.map((_, j) => { const share = o[i][i] ? o[i][j] / o[i][i] : 0; return `<span class="mc" style="background:color-mix(in srgb, ${col(i)} ${i === j ? 0 : Math.round(8 + share * 70)}%, var(--sunk))">${i === j ? `<em>${full(o[i][i])}</em>` : `<b>${pct(share)}</b><small>${full(o[i][j])}</small>`}</span>`; }).join("")}`).join("")}</div>`;
    const pairs = [];
    f.forEach((r, i) => r.forEach((v, j) => { if (v) pairs.push(`<li>${name(i)}<span class="muted">follows</span>${name(j)}</li>`); }));
    return section("Shared followers", `Read a row from left to right: this share of the creator’s followers also follows the other one. Together the squad has ${full(u)} different followers, and ${full(b[3])} of them follow all four.`, matrix, "wide")
      + `<div class="two">${section("Fans of more than one", "", `<div class="ladder one">${[1, 2, 3, 4].map((k) => `<div class="lb-row"><span class="lb-n">${k === 1 ? "Follow one" : k === 4 ? "Follow all four" : k === 2 ? "Follow two" : "Follow three"}</span><span class="lb-b"><i style="width:${(b[k - 1] / Math.max(...b)) * 100}%;background:var(--ink)"></i></span><b>${full(b[k - 1])}</b></div>`).join("")}</div>`)}${section("Who follows who", "", `<ul class="chase">${pairs.join("") || "<li>Nobody yet.</li>"}</ul>`)}</div>`
      + section("When they comment", "Comments by hour of the day, Berlin time.", `${legend()}<div class="chart" id="talkHours"></div>`, "wide")
      + section("What fans say", "From public comments under the games. Names are never stored or shown.", `<div class="four talks">${D.creators.map((c, i) => `<div><h3>${name(i)}</h3>${talk(i)}</div>`).join("")}</div>`, "wide");
  }
  const fansAfter = () => bars($("#talkHours"), { x: [...Array(24).keys()], series: D.creators.map((c, i) => ({ name: c.name, color: col(i), v: c.talk.hours })), h: 240, tipHead: (h) => `${String(h).padStart(2, "0")}:00`, xl: (h) => `${String(h).padStart(2, "0")}`, label: "Comments by hour" });

  // ---------------------------------------------------------------- Records
  function records() {
    const top = (f, min = 0) => [...D.games].filter((g) => g.p >= min && f(g) !== null).sort((a, b) => f(b) - f(a)).slice(0, 5);
    const board = (title, note, rows) => `<div class="board"><h3>${title}</h3>${note ? `<p>${note}</p>` : ""}<ol>${rows.map((r) => `<li style="--c:${col(r.c)}">${r.g ? `<button type="button" class="lnk" data-game="${r.g}">${esc(G[r.g].t)}</button>` : `<a class="lnk" href="#creator/${C(r.c).key}">${esc(C(r.c).name)}</a>`}<b>${r.v}</b>${r.s ? `<small>${r.s}</small>` : ""}</li>`).join("") || `<li class="none">Nothing recorded yet.</li>`}</ol></div>`;
    const gl = (f, v, min) => top(f, min).map((g) => ({ c: g.c, g: g.id, v: v(g), s: esc(C(g.c).name) }));
    const cr = (f, v, s) => D.creators.map((c, i) => ({ c: i, k: f(c, i), v: null })).filter((x) => x.k !== null && x.k !== undefined).sort((a, b) => b.k - a.k).map((x) => ({ c: x.c, v: v(x.k, x.c), s: s ? s(x.c) : "" }));
    const fast = (k) => (D.fastest[k] || []).filter((x) => G[x.g]).map((x) => ({ c: G[x.g].c, g: x.g, v: span(x.sec), s: esc(C(G[x.g].c).name) }));
    const words = {};
    D.games.forEach((g) => new Set((g.t.toLowerCase().match(/[\p{L}\d+]{2,}/gu) || []).filter((w) => /\p{L}{2}/u.test(w) && !/^(the|and|for|of|to|in|an|vs|my|with|your|on|or)$/.test(w))).forEach((w) => { const x = (words[w] = words[w] || { n: 0, p: 0, c: [0, 0, 0, 0] }); x.n++; x.p += g.p; x.c[g.c]++; }));
    const W = Object.entries(words).filter(([, x]) => x.n >= 3).map(([w, x]) => ({ w, ...x, avg: x.p / x.n })).sort((a, b) => b.avg - a.avg).slice(0, 16), wh = W[0] ? W[0].avg : 1;
    return section("Record book", `Records that need history count from ${dateFmt(D.start)}, when the tracking started.`, `<div class="boards">
      ${board("Best day of a creator", "", cr((c) => c.best_day && c.best_day.v, (v) => plus(v), (i) => longFmt(C(i).best_day.t)))}
      ${board("Best hour of a creator", "", cr((c) => c.best_hour && c.best_hour.v, (v) => plus(v), (i) => `${longFmt(C(i).best_hour.t)}, ${SQ.hourFmt(C(i).best_hour.t)}`))}
      ${board("Best day of a single game", "", D.top_days.filter((x) => G[x.g]).slice(0, 5).map((x) => ({ c: G[x.g].c, g: x.g, v: plus(x.v), s: longFmt(x.t) })))}
      ${board("Fastest to 1,000 plays", "", fast(1000))}${board("Fastest to 10,000 plays", "", fast(10000))}${board("Fastest to 100,000 plays", "", fast(100000))}${(D.fastest[1000000] || []).length ? board("Fastest to 1,000,000 plays", "", fast(1000000)) : ""}
      ${board("Most played", "", gl((g) => g.p, (g) => full(g.p)))}
      ${board("Most liked", "", gl((g) => g.l, (g) => full(g.l)))}
      ${board("Best like rate", "Likes per 1,000 plays, from 10,000 plays.", gl((g) => per1k(g.l, g.p), (g) => per1k(g.l, g.p).toFixed(1), 1e4))}
      ${board("Shared the most", "", gl((g) => g.s, (g) => full(g.s)))}
      ${board("Most contagious", "Shares per 1,000 plays, from 10,000 plays.", gl((g) => per1k(g.s, g.p), (g) => per1k(g.s, g.p).toFixed(1), 1e4))}
      ${board("Most talked about", "", gl((g) => g.m, (g) => full(g.m)))}
      ${board("Starts the most conversations", "Comments per 1,000 plays, from 10,000 plays.", gl((g) => per1k(g.m, g.p), (g) => per1k(g.m, g.p).toFixed(2), 1e4))}
      ${board("Most remixed", "", gl((g) => g.r, (g) => full(g.r)))}
      ${board("Most plays per day since release", "From 7 days old.", [...D.games].filter((g) => now() - g.fp > 7 * 86400).sort((a, b) => perDay(b) - perDay(a)).slice(0, 5).map((g) => ({ c: g.c, g: g.id, v: full(perDay(g)), s: esc(C(g.c).name) })))}
      ${board("Evergreens", "The oldest games that still got 100 plays this week.", [...D.games].filter((g) => g.d7 >= 100).sort((a, b) => a.fp - b.fp).slice(0, 5).map((g) => ({ c: g.c, g: g.id, v: plus(g.d7), s: `since ${dateFmt(g.fp)}` })))}
    </div>`, "wide")
      + section("Words that work", "Words in at least three game titles, by average plays per game. The colours show whose games use them.", `<div class="wordbars">${W.map((x) => `<div class="lb-row"><span class="lb-n">${esc(x.w)}</span><span class="lb-b"><span style="width:${(x.avg / wh) * 100}%">${x.c.map((n, i) => (n ? `<i style="flex:${n};background:${col(i)}"></i>` : "")).join("")}</span></span><b>${short(x.avg)}</b><small>${x.n} games</small></div>`).join("")}</div>`, "wide")
      + section("Part of something bigger", "", `<p class="lead">Of all plays on the ${full(D.site.creators)} creators known to the tracker, the squad has <b>${pct(sum(D.creators, (c) => c.plays) / D.site.plays)}</b>.</p>`, "wide");
  }

  // ---------------------------------------------------------------- one creator
  function creator() {
    const i = D.creators.findIndex((c) => c.key === arg);
    if (i < 0) return `<p class="none">This creator is not part of the squad.</p>`;
    const c = C(i), g = mine(i), t10 = sum(g.slice(0, 5), (x) => x.p) / c.plays, kp = (l, v, s = "") => `<div><span>${l}</span><b>${v}</b><small>${s}</small></div>`;
    return `<section class="profile" style="--c:${col(i)}">${safe(c.cover) ? `<img class="cover" src="${esc(sized(c.cover, 1200))}" alt="">` : ""}<div class="profile-in">${pic(c.avatar, "ava xl", 240)}<div><h1>${esc(c.name)}</h1><p><a href="${SITE}/profile/${encodeURIComponent(c.name)}" target="_blank" rel="noopener">Open on Astrocade</a></p></div><p class="pbig">${N("p" + i, c.plays)}<span>plays</span></p></div></section>
      <div class="facts" style="--c:${col(i)}">${kp("Today", N("t" + i, today(i), "plus"))}${kp("Last 7 days", plus(c.d7), c.d7 ? `${full(c.d7 / 7)} a day` : "")}${kp("Last 30 days", plus(c.d30), c.d30 ? `${full(c.d30 / 30)} a day` : "")}${kp("Among all creators", "#" + full(c.rank), "by plays")}${kp("Followers", N("f" + i, c.followers), `#${full(c.follower_rank)} of all`)}${kp("Games", full(g.length), `${g.filter((x) => x.p >= 1e5).length} over 100K`)}${kp("Likes", full(c.likes), `${per1k(c.likes, c.plays).toFixed(1)} per 1,000 plays`)}${kp("Shares", full(c.shares), `${per1k(c.shares, c.plays).toFixed(1)} per 1,000 plays`)}${kp("Comments", full(c.comments), "")}${kp("Remixes by others", full(c.remixes), "")}${kp("Top 5 games", pct(t10), "of all plays")}${kp("Remixes made", full(sum(g, (x) => x.rx)), `of ${g.length} games`)}</div>
      ${section("Total plays", "", `<div class="chart" id="cTotal"></div>`, "wide")}
      ${section("New plays per day", "", `<div class="chart" id="cDays"></div>`, "wide")}
      <div class="two">${section("When people play", "Berlin time.", `<div id="cHeat"></div>`)}${section("Followers", "", `<div class="chart" id="cFol"></div>`)}</div>
      ${section("All games", "Sized by plays.", `<div id="cTree"></div>`, "wide")}
      <div class="two">${section("Growing now", "Last 7 days.", `<div class="glist">${[...g].filter((x) => x.d7).sort((a, b) => b.d7 - a.d7).slice(0, 8).map((x, k) => gameRow(x, k + 1, plus(x.d7), short(x.p) + " total")).join("") || `<p class="none">No growth recorded this week.</p>`}</div>`)}${section("What fans say", "", talk(i, true))}</div>
      ${section("History", "", feed(grouped(D.events.filter((e) => e.c === i)).slice(0, 20)) || "", "wide")}`;
  }
  function creatorAfter() {
    const i = D.creators.findIndex((c) => c.key === arg), c = C(i);
    if (!c) return;
    const one = (v) => [{ name: c.name, color: col(i), v }];
    lines($("#cTotal"), { x: D.days, series: one(c.day), h: 300, area: true, label: "Total plays" });
    bars($("#cDays"), { x: D.days, series: one(c.gain), h: 230, label: "New plays per day" });
    heat($("#cHeat"), c.heat, col(i));
    lines($("#cFol"), { x: D.days, series: one(c.day_followers), h: 230, label: "Followers" });
    treemap($("#cTree"), treeItems(mine(i)), { h: 420, label: "Games by plays" });
  }

  // ---------------------------------------------------------------- one game
  async function openGame(id) {
    const g = G[id];
    if (!g) return;
    SQ.hideTip();
    const c = C(g.c), age = Math.max(1, (now() - g.fp) / 86400), cats = D.cats.filter((x) => x.g === id).sort((a, b) => b.hours - a.hours), box = $("#sheetBody"), dlg = $("#sheet");
    const kp = (l, v, s = "") => `<div><span>${l}</span><b>${v}</b><small>${s}</small></div>`;
    box.innerHTML = `<div class="sheet-top" style="--c:${col(g.c)}">${pic(g.th, "shot", 480)}<div><h2>${esc(g.t)}</h2><p>${name(g.c)}</p><p class="muted">Published ${dateFmt(g.fp)}, last update ${ago(g.lp)}${g.rx ? ". It is a remix." : ""}</p><p><a class="play" href="${SITE}/games/game/${esc(g.id)}" target="_blank" rel="noopener">Play on Astrocade</a></p></div><button type="button" class="icon-btn close" aria-label="Close"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button></div>
      ${g.d ? `<p class="desc">${esc(g.d)}</p>` : ""}
      <div class="facts" style="--c:${col(g.c)}">${kp("Plays", full(g.p), g.rank ? `#${full(g.rank)} of all games` : "")}${kp("Last 24 hours", plus(g.d1))}${kp("Last 7 days", plus(g.d7))}${kp("Last 30 days", plus(g.d30))}${kp("Plays per day", full(g.p / age), "since release")}${kp("Likes", full(g.l), `${per1k(g.l, g.p).toFixed(1)} per 1,000 plays`)}${kp("Shares", full(g.s), `${per1k(g.s, g.p).toFixed(1)} per 1,000 plays`)}${kp("Comments", full(g.m))}${kp("Remixes", full(g.r))}${kp("Part of the creator", pct(g.p / c.plays), "of all plays")}${g.lb ? `<div id="lbTop"><span>Top score</span><b>…</b><small></small></div>` : ""}</div>
      <h3>New plays per day</h3><div class="chart" id="gDays"></div><h3>Total plays</h3><div class="chart" id="gTotal"></div><div id="gHours"></div>
      ${cats.length ? `<h3>In category lists</h3><ul class="chase">${cats.slice(0, 12).map((x) => `<li><b>${esc(x.label)}</b><span class="muted">best place ${x.best}, ${full(x.hours)} hours${x.now ? `, now on place ${x.now}` : ""}</span></li>`).join("")}</ul>` : ""}`;
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
    if (g.lb) get(`/leaderboard?gameId=${id}&numEntries=10`).then((j) => { const e = $("#lbTop"), s = (j.entries || []).map((x) => +x.score).filter(isFinite); if (e) { $("b", e).textContent = s.length ? short(s[0]) : "–"; $("small", e).textContent = s.length > 1 ? `place ${s.length}: ${short(s[s.length - 1])}` : ""; } }).catch(() => $("#lbTop")?.remove());
    await history();
    const h = H && H.games[id];
    if (!dlg.open || !$("#gDays")) return;
    if (!h || h.d.length < 2) { $("#gDays").innerHTML = $("#gTotal").innerHTML = `<p class="none">This game is too new for a chart.</p>`; return; }
    const x = H.days.slice(h.o), color = col(g.c), one = (v) => [{ name: g.t, color, v }], fresh = H.launch[id];
    bars($("#gDays"), { x: fresh ? x : x.slice(1), series: one(h.d.map((v, k) => (k ? v - h.d[k - 1] : v)).slice(fresh ? 0 : 1)), h: 210, label: "New plays per day" });
    lines($("#gTotal"), { x, series: one(h.d), h: 210, area: true, label: "Total plays" });
    if (h.h) { $("#gHours").innerHTML = `<h3>Plays per hour, last 3 days</h3><div class="chart" id="gH"></div>`; const v = h.h; bars($("#gH"), { x: v.slice(1).map((_, k) => H.h_from + (k + 1) * 3600), series: one(v.slice(1).map((y, k) => (v[k] === null ? 0 : y - v[k]))), h: 180, tipHead: (t) => `${longFmt(t)}, ${SQ.hourFmt(t)}`, xl: SQ.hourFmt, label: "Plays per hour" }); }
  }

  // ---------------------------------------------------------------- running it
  let hp = null;
  const history = () => (hp = hp || fetch("history.json?" + D.generated).then((r) => r.json()).then((j) => (H = j)).catch(() => { hp = null; return null; }));
  const PAGE = { live: [live], trends: [trends, trendsAfter], versus: [versus, versusAfter], games: [games, gamesAfter], lists: [lists, listsAfter], fans: [fans, fansAfter], records: [records], creator: [creator, creatorAfter] };
  function render(keep) {
    const y = scrollY;
    SQ.hideTip();
    $("#main").innerHTML = PAGE[view][0]();
    $("#main").className = "v-" + view;
    if (PAGE[view][1]) PAGE[view][1]();
    $$("#nav a").forEach((a) => { const on = a.dataset.v === view; a.toggleAttribute("aria-current", on); if (on) { a.setAttribute("aria-current", "page"); const n = $("#nav"); n.scrollLeft = a.offsetLeft - (n.clientWidth - a.offsetWidth) / 2; } });
    document.title = (view === "creator" ? (D.creators.find((c) => c.key === arg) || {}).name : VIEWS.find((v) => v[0] === view)[1]) + " | Astro Squad";
    scrollTo(0, keep ? y : 0);
    let k = 20;
    const more = $("#moreFeed");
    if (more) more.onclick = () => { k += 40; $(".feed").outerHTML = feed(grouped(D.events).slice(0, k)); more.hidden = k >= grouped(D.events).length; };
  }
  function route() {
    const [v, a] = location.hash.slice(1).split("/");
    view = PAGE[v] ? v : "live"; arg = a || "";
    if ($("#sheet").open) $("#sheet").close();
    render();
  }
  document.addEventListener("click", (e) => {
    const s = e.target.closest("[data-set]");
    if (s) { S[s.dataset.set] = s.dataset.v; if (s.dataset.set === "gwho") { S.gshow = 40; $$('[data-set="gwho"]').forEach((b) => b.setAttribute("aria-pressed", b === s)); return gameList(); } if (s.dataset.set === "launchWho") { $$('[data-set="launchWho"]').forEach((b) => b.setAttribute("aria-pressed", b === s)); return drawLaunches(); } return render(true); }
    const g = e.target.closest("[data-game]");
    if (g) return openGame(g.dataset.game);
    if (e.target.closest(".close") || e.target === $("#sheet")) $("#sheet").close();
  });
  $("#theme").onclick = () => {
    const dark = getComputedStyle(document.documentElement).colorScheme.includes("dark") ? "light" : "dark";
    document.documentElement.dataset.theme = dark;
    try { localStorage.setItem("squad-theme", dark); } catch (e) { /* private window */ }
  };
  document.addEventListener("error", (e) => { if (e.target.tagName === "IMG") e.target.style.visibility = "hidden"; }, true);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && D && now() - lastOk > 55) poll(); });
  (async () => {
    try {
      const r = await fetch("data.json", { cache: "no-cache" });
      if (!r.ok) throw new Error(r.status);
      D = await r.json();
    } catch (e) { $("#main").innerHTML = `<p class="none">The numbers could not be loaded. Check your connection and reload the page.</p>`; $("#status").textContent = "Offline"; return; }
    D.games.forEach((g) => (G[g.id] = g));
    opened = now();
    $("#nav").innerHTML = VIEWS.map(([v, l]) => `<a href="#${v}" data-v="${v}">${l}</a>`).join("");
    $("#footInfo").textContent = `History since ${dateFmt(D.start)}, last recorded ${new Date(D.generated * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. Play counts are read live every minute.`;
    addEventListener("hashchange", route);
    route(); status();
    poll(); setInterval(poll, 60000); setInterval(status, 5000);
  })();
})();
