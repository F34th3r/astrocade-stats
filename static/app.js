/* Astrocade Tracker dashboard */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const ASTRO = "https://www.astrocade.com";
  const COLOR = { accent: "#2a78d6", accentFill: "rgba(42,120,214,.10)", grid: "#eef0f3", ink: "#6b7280" };
  const PAGE = 50;

  // ---------- formatting
  const nf = new Intl.NumberFormat("en-US");
  const fmt = (n) => (n === null || n === undefined ? "–" : nf.format(Math.round(n)));
  const compact = (n) => {
    if (n === null || n === undefined) return "–";
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
    if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.0+$/, "") + "M";
    if (a >= 1e4) return (n / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, "") + "K";
    return nf.format(Math.round(n));
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ago = (ts) => {
    if (!ts) return "never";
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
  };
  const until = (ts) => {
    const s = ts - Date.now() / 1000;
    if (s <= 30) return "soon";
    return "in " + Math.ceil(s / 60) + " min";
  };
  const dateStr = (ts) => (ts ? new Date(ts * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "–");
  const timeStr = (ts) => new Date(ts * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const hourStr = (ts) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const spanLabel = (h) => (h >= 48 ? Math.round(h / 24) + " d" : h >= 1 ? (h < 10 ? h.toFixed(1) : Math.round(h)) + " h" : Math.max(1, Math.round(h * 60)) + " min");

  // ---------- money estimate: every play is worth RATE (from your Astrocade numbers, see the Money tab)
  let RATE = null, CUR = "$";
  const usd = (plays, dec) => {
    if (!RATE || plays === null || plays === undefined || !isFinite(plays)) return "";
    const v = plays * RATE, a = Math.abs(v);
    const d = dec ?? (a < 10 ? 2 : 0);
    const n = a >= 1e6 ? (v / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M" : a >= 1e4 ? (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K" : new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
    return /^[A-Za-z]/.test(CUR) ? `${n} ${CUR}` : CUR + n;
  };
  const usdLine = (plays, pre = "≈ ") => (usd(plays) ? `<span class="usd">${pre}${usd(plays)}</span>` : "");
  const usdTail = (plays) => (usd(plays) ? ` · ≈ ${usd(plays)}` : "");

  function gainCell(v, money = false) {
    if (v === null || v === undefined) return `<span class="gain zero" title="Not enough history for this game yet">–</span>`;
    return `<span class="${v > 0 ? "gain" : "gain zero"}">${v > 0 ? "+" : ""}${fmt(v)}</span>${money && v > 0 ? usdLine(v, "+") : ""}`;
  }
  const NAMES = { h1: "Last hour", d1: "Last 24h", d7: "Last 7 days" };
  // header cell for a growth column; shows the span actually measured while history is still short
  function winTh(windows, alias, sort, active) {
    const w = windows && windows[alias];
    const note = !w ? "" : !w.seconds ? `<span class="span">collecting</span>` : !w.complete ? `<span class="span">first ${spanLabel(w.hours)}</span>` : "";
    return `<th class="r sortable ${active === sort ? "sorted" : ""}" data-sort="${sort}">${NAMES[alias]}${active === sort ? " ↓" : ""}${note}</th>`;
  }
  const sortTh = (label, sort, active, cls = "r") => `<th class="${cls} sortable ${active === sort ? "sorted" : ""}" data-sort="${sort}">${label}${active === sort ? " ↓" : ""}</th>`;
  function windowNote(windows) {
    if (!windows) return "";
    const d = windows.d1, h = windows.h1;
    if (!d.seconds) return `<div class="note">Growth numbers appear once each game has been read twice. The tracker re-reads every game about every 4 hours, so this fills in soon after it starts.</div>`;
    if (!d.complete) return `<div class="note">The tracker has <b>${spanLabel(d.hours)}</b> of history so far. Until it has a full day, “Last 24h” and “Last 7 days” show the plays gained in that same ${spanLabel(d.hours)} for every row, so the order is fair.${h.complete ? "" : ` “Last hour” uses the same ${spanLabel(h.hours)}.`} A dash means the game has not been read twice yet.</div>`;
    if (!windows.d7.complete) return `<div class="note">“Last 7 days” shows the first ${spanLabel(windows.d7.hours)} until a full week has been collected.</div>`;
    return "";
  }
  const signed = (v) => (v > 0 ? "+" : "") + fmt(v);
  const pct = (v, digits = 0) => (v === null || v === undefined ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v * 100).toFixed(digits) + "%");

  // ---------- outlook helpers
  const OL = { growing: ["Growing", "up", "▲"], steady: ["Steady", "flat", "▶"], losing: ["Losing", "down", "▼"], quiet: ["Quiet", "q", "·"] };
  const confLevel = (c) => (c === null || c === undefined ? 0 : c >= 0.65 ? 3 : c >= 0.45 ? 2 : 1);
  const confWord = (c) => ["Unknown", "Low", "Medium", "High"][confLevel(c)];
  function confMeter(c) {
    if (c === null || c === undefined) return "";
    return `<span class="conf c${confLevel(c)}" title="${confWord(c)} confidence: in testing, ${Math.round(c * 100)} of 100 similar predictions were right"><i></i><i></i><i></i></span>`;
  }
  const SITE = { growing: ["Astrocade is growing", "up", "▲"], steady: ["Astrocade is holding steady", "flat", "▶"], losing: ["Astrocade is losing players", "down", "▼"] };
  const sureWord = (p) => { const q = Math.max(p, 1 - p); return q >= 0.9 ? "very likely" : q >= 0.75 ? "likely" : "uncertain"; };
  function siteSentence(f) {
    const dir = f.per_day_trend >= 0 ? "rising" : "falling";
    return `Plays per day are ${dir} about ${Math.abs(f.per_day_trend * 100).toFixed(1)}% a day (same ${fmt(f.creators)} creators, last ${f.days} days). If that continues: <b>≈ ${compact(f.next7)}</b> plays in the next 7 days${usd(f.next7) ? " (≈ " + usd(f.next7) + " paid to creators at your rate)" : ""}, <b>${pct(f.change)}</b> vs the last 7 (likely ${compact(f.next7_lo)}–${compact(f.next7_hi)}).`;
  }

  function outlookPill(o, { showPct = true } = {}) {
    if (!o) return `<span class="ol none" title="Needs about a day of history">–</span>`;
    const [label, cls, ic] = OL[o.verdict] || OL.quiet;
    const tip = o.verdict === "quiet" ? "Fewer than 30 plays in 3 days: too few to call a direction"
      : `Next 3 days vs the last 3 days: ${pct(o.change)} plays per day expected. ${confWord(o.confidence)} confidence.`;
    return `<span class="ol ${cls}" title="${esc(tip)}">${ic} ${label}${showPct && o.verdict !== "quiet" ? ` <span class="pct">${pct(o.change)}</span>` : ""}</span>`;
  }
  const gameUrl = (g) => `${ASTRO}/games/${g.slug || "game"}/${g.game_id}`;
  const sized = (src, w) => (src && src.includes("d2oir5eh8rty2e.cloudfront.net") && !src.includes("?") ? `${src}?width=${w}` : src);
  const img = (src, cls) => (src ? `<img class="${cls}" src="${esc(sized(src, 120))}" loading="lazy" alt="" onerror="this.style.visibility='hidden'">` : `<span class="${cls}"></span>`);

  // ---------- api
  async function api(path, opts) {
    const r = await fetch(path, opts);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const post = (path, body) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  // ---------- charts
  const charts = {};
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = COLOR.ink;

  function tooltipOpts(labelFn) {
    return {
      backgroundColor: "#111827", padding: 9, cornerRadius: 6, displayColors: false,
      titleFont: { weight: "500" }, callbacks: { title: (items) => timeStr(items[0].parsed.x), label: labelFn },
    };
  }

  function lineChart(id, points, label) {
    destroy(id);
    const el = document.getElementById(id);
    if (!el) return;
    const data = points.map((p) => ({ x: p[0], y: p[1] }));
    const span = data.length > 1 ? data[data.length - 1].x - data[0].x : 0;
    charts[id] = new Chart(el, {
      type: "line",
      data: { datasets: [{ label, data, borderColor: COLOR.accent, backgroundColor: COLOR.accentFill, fill: true, borderWidth: 2, tension: 0.25, pointRadius: data.length < 30 ? 3 : 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.accent }] },
      options: {
        maintainAspectRatio: false, animation: false, interaction: { mode: "nearest", axis: "x", intersect: false },
        plugins: { legend: { display: false }, tooltip: tooltipOpts((c) => `${label}: ${fmt(c.parsed.y)}${/plays/i.test(label) ? usdTail(c.parsed.y) : ""}`) },
        scales: {
          x: { type: "linear", min: data[0]?.x, max: data[data.length - 1]?.x, grid: { display: false }, border: { color: COLOR.grid }, ticks: { maxTicksLimit: 6, callback: (v) => (span > 2 * 86400 ? new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : hourStr(v)) } },
          y: { grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => compact(v) } },
        },
      },
    });
  }

  function barChart(id, points, label) {
    destroy(id);
    const el = document.getElementById(id);
    if (!el) return;
    const data = points.map((p) => ({ x: p[0] + 1800, y: p[1] }));
    charts[id] = new Chart(el, {
      type: "bar",
      data: { datasets: [{ label, data, backgroundColor: points.map((p) => (p[2] === "partial" ? "rgba(42,120,214,.4)" : COLOR.accent)), borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: "bottom", barPercentage: 0.82, categoryPercentage: 1 }] },
      options: {
        maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { ...tooltipOpts((c) => `${fmt(c.parsed.y)} plays${points[c.dataIndex][2] ? " (hour in progress)" : ""}`), callbacks: { title: (it) => { const t = it[0].parsed.x - 1800; return `${timeStr(t)} – ${hourStr(t + 3600)}`; }, label: (c) => `${fmt(c.parsed.y)} plays${usdTail(c.parsed.y)}${points[c.dataIndex][2] ? " (hour in progress)" : ""}` } } },
        scales: {
          x: { type: "linear", offset: false, grid: { display: false }, border: { color: COLOR.grid }, ticks: { maxTicksLimit: 8, callback: (v) => hourStr(v) } },
          y: { beginAtZero: true, grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => compact(v) } },
        },
      },
    });
  }
  function destroy(id) { if (charts[id]) { charts[id].destroy(); delete charts[id]; } }
  function chartOrEmpty(boxSel, points, minPoints, msg) {
    const box = typeof boxSel === "string" ? $(boxSel) : boxSel;
    const enough = points && points.length >= minPoints;
    box.querySelector(".empty")?.remove();
    box.querySelector("canvas").style.display = enough ? "" : "none";
    if (!enough) box.insertAdjacentHTML("beforeend", `<div class="empty">${msg}</div>`);
    return enough;
  }

  // ---------- tables
  function gamesTable(rows, { showCreator = true, startRank = null, compactCols = false, windows = null, sort = "" } = {}) {
    if (!rows.length) return `<div class="empty">No games yet. Data appears after the first collection cycle.</div>`;
    const head = `<tr><th class="rank">#</th><th>Game</th>${sortTh("Plays", "plays", sort)}${winTh(windows, "h1", "gain_h1", sort)}${winTh(windows, "d1", "gain", sort)}${compactCols ? "" : `${winTh(windows, "d7", "gain_d7", sort)}<th class="r">Plays / hour</th>${sortTh("Shares", "shares", sort)}${sortTh("Likes", "likes", sort)}`}${sortTh("Outlook", "outlook", sort, "")}</tr>`;
    const body = rows.map((g, i) => `
      <tr class="click ${g.is_mine ? "mine" : ""}" data-game="${g.game_id}">
        <td class="rank">${startRank === null ? fmt(g.rank) : startRank + i}</td>
        <td><div class="game-cell">${img(g.thumbnail, "thumb")}<div><div class="t">${esc(g.title || "Untitled")}${g.is_mine ? '<span class="badge you">You</span>' : ""}${g.review_status === "rejected" ? '<span class="badge warn">Rejected</span>' : ""}</div>${showCreator ? `<div class="u">@${esc(g.username)}</div>` : `<div class="u">Rank #${fmt(g.rank)} on Astrocade</div>`}</div></div></td>
        <td class="r num"><b>${fmt(g.plays)}</b>${usdLine(g.plays)}</td>
        <td class="r">${gainCell(g.h1, true)}</td>
        <td class="r">${gainCell(g.d1, true)}</td>
        ${compactCols ? "" : `<td class="r">${gainCell(g.d7, true)}</td>
        <td class="r num">${g.rate === null || g.rate === undefined ? "–" : fmt(g.rate)}${g.rate ? usdLine(g.rate) : ""}</td>
        <td class="r num">${fmt(g.shares)}</td>
        <td class="r num">${fmt(g.likes)}</td>`}
        <td>${outlookPill(g.outlook)}</td>
      </tr>`).join("");
    return `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  }

  function creatorsTable(rows, me, windows, sort) {
    if (!rows.length) return `<div class="empty">No creator found.</div>`;
    const head = `<tr><th class="rank">#</th><th>Creator</th>${sortTh("Total plays", "plays", sort)}${winTh(windows, "d1", "gain", sort)}${winTh(windows, "d7", "gain_d7", sort)}<th class="r">Plays / hour</th>${sortTh("Followers", "followers", sort)}${sortTh("Games tracked", "games", sort)}<th>Top game</th></tr>`;
    const body = rows.map((c) => `
      <tr class="click ${c.username === me ? "mine" : ""}" data-creator="${esc(c.username)}">
        <td class="rank">${fmt(c.rank)}</td>
        <td><div class="game-cell" style="min-width:160px">${img(c.avatar, "avatar sm")}<span class="t">@${esc(c.username)}</span>${c.username === me ? '<span class="badge you">You</span>' : ""}</div></td>
        <td class="r num"><b>${fmt(c.total_plays)}</b>${usdLine(c.total_plays)}</td>
        <td class="r">${gainCell(c.d1, true)}</td>
        <td class="r">${gainCell(c.d7, true)}</td>
        <td class="r num">${c.rate === null || c.rate === undefined ? "–" : fmt(c.rate)}${c.rate ? usdLine(c.rate) : ""}</td>
        <td class="r num">${fmt(c.followers)}</td>
        <td class="r num">${fmt(c.games)}</td>
        <td class="muted" style="max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.top_game || "")}</td>
      </tr>`).join("");
    return `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  }

  const growthVal = (x) => `<span class="gain">+${fmt(x.d1)}</span><span class="span">${usd(x.d1) ? "≈ " + usd(x.d1) + " · " : ""}${x.rate ? fmt(x.rate) + " / hour" : ""}</span>`;

  function compactList(items, kind, emptyMsg = "Needs a few hours of history.") {
    if (!items.length) return `<div class="empty">${emptyMsg}</div>`;
    return `<div class="list">${items.map((x, i) => kind === "creator" ? `
      <div class="item ${x.username === state.me ? "mine" : ""}" data-creator="${esc(x.username)}">
        <span class="pos">${i + 1}</span>${img(x.avatar, "avatar sm")}
        <div class="main"><div class="t">@${esc(x.username)}</div><div class="u">${fmt(x.total_plays)} total plays${usdTail(x.total_plays)}</div></div>
        <div class="val">${x.valueHtml ?? growthVal(x)}</div>
      </div>` : `
      <div class="item ${x.is_mine ? "mine" : ""}" data-game="${x.game_id}">
        <span class="pos">${x.pos ?? i + 1}</span>${img(x.thumbnail, "thumb")}
        <div class="main"><div class="t">${esc(x.title)}</div><div class="u">@${esc(x.username)}${x.plays ? usdTail(x.plays) + " earned" : ""}</div></div>
        <div class="val">${x.valueHtml ?? growthVal(x)}</div>
      </div>`).join("")}</div>`;
  }
  const winSub = (w) => (!w || !w.seconds ? "collecting" : w.complete ? "" : `first ${spanLabel(w.hours)}`);

  // ---------- state & routing
  const state = { me: "", tab: "overview", gamesOffset: 0, creatorsOffset: 0, overview: null };

  function route() {
    const tab = (location.hash || "#overview").slice(1).split("/")[0];
    state.tab = ["overview", "mygames", "money", "outlook", "insights", "watchlist", "code", "games", "creators", "economy", "categories", "traffic", "collector"].includes(tab) ? tab : "overview";
    document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "view-" + state.tab));
    document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === state.tab));
    loadTab();
  }

  function loadTab() {
    ({ overview: loadOverview, mygames: loadMyGames, money: loadMoney, outlook: loadOutlook, insights: loadInsights, watchlist: loadWatchlist, code: loadCode, games: loadGames, creators: loadCreators, economy: loadEconomy, categories: loadCategories, traffic: loadTraffic, collector: loadCollector })[state.tab]()
      .catch((e) => console.error(e));
  }

  // ---------- overview
  async function loadOverview() {
    const o = await api("/api/overview");
    state.overview = o;
    state.me = o.username;
    renderStatus(o.status);
    const sf = o.site_forecast;
    const sb = $("#siteBanner");
    if (sf) {
      const W = SITE[sf.verdict];
      sb.hidden = false;
      sb.innerHTML = `<span class="word ${W[1]}">${W[2]} ${W[0]}</span><span class="muted small">${pct(sf.change)} plays expected next 7 days vs the last 7 · trend ${pct(sf.per_day_trend, 1)} a day</span><span class="go">Site traffic →</span>`;
    } else sb.hidden = true;
    const me = o.me;
    if (!me) {
      $("#profileCard").innerHTML = `<div class="empty" style="flex:1">Waiting for the first data about @${esc(o.username)}… The collector is running.</div>`;
      $("#myKpis").innerHTML = "";
      return;
    }
    const bestGame = me.games[0];
    $("#profileCard").innerHTML = `
      ${img(me.avatar, "avatar")}
      <div>
        <div class="name">@${esc(me.username)}</div>
        <div class="meta"><span>${fmt(me.followers)} followers</span><span>${fmt(me.followees)} following</span><span>${fmt(me.games.length)} public games</span>
        <a class="link" href="${ASTRO}/profile/${encodeURIComponent(me.username)}" target="_blank" rel="noopener">View on Astrocade ↗</a></div>
      </div>
      <div class="right">
        <div class="muted small">Creator rank by total plays</div>
        <div class="rank-big">#${fmt(me.rank)}</div>
        <div class="muted small">of ${fmt(me.creators_total)} creators tracked</div>
      </div>`;
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    const gk = (v) => (v === null || v === undefined ? "–" : signed(v));
    const gs = (w) => (!w || !w.seconds ? "needs a few more minutes of data" : w.complete ? "plays gained" : `plays gained in the first ${spanLabel(w.hours)} tracked`);
    $("#myKpis").innerHTML = [
      kpi("Total plays", fmt(me.total_plays), `${usd(me.total_plays) ? "≈ " + usd(me.total_plays) + " · " : ""}updated ${ago(me.data_ts)}`),
      kpi("Last hour", gk(me.h1), (me.h1 > 0 && usd(me.h1) ? "≈ " + usd(me.h1) + " · " : "") + gs(me.windows.h1)),
      kpi("Last 24 hours", gk(me.d1), (me.d1 > 0 && usd(me.d1) ? "≈ " + usd(me.d1) + " · " : "") + gs(me.windows.d1)),
      kpi("Last 7 days", gk(me.d7), (me.d7 > 0 && usd(me.d7) ? "≈ " + usd(me.d7) + " · " : "") + gs(me.windows.d7)),
      kpi("Followers", fmt(me.followers), `follower rank #${fmt(me.rank_followers)}`),
      kpi("Best game", bestGame ? compact(bestGame.plays) : "–", bestGame ? esc(bestGame.title) + usdTail(bestGame.plays) : ""),
      me.outlook && me.outlook.verdict
        ? kpi("Outlook, next 7 days", `<a class="link" href="#outlook">${OL[me.outlook.verdict][0]} ${pct(me.outlook.change)}</a>`, `≈ ${compact(me.outlook.next7)} plays expected${usdTail(me.outlook.next7)}`)
        : kpi("Outlook, next 7 days", "–", "needs about a day of history"),
    ].join("");

    api("/api/money").then((M) => {
      if (!M || !M.ready) return;
      const v = M.earned, c = M.settings.cur || "$";
      const n = new Intl.NumberFormat("en-US", { maximumFractionDigits: v < 100 ? 2 : 0, minimumFractionDigits: v < 100 ? 2 : 0 }).format(v);
      const today = M.today !== null ? M.today * M.settings.per_play : null;
      $("#myKpis").insertAdjacentHTML("beforeend", kpi("Earned (estimate)", `<a class="link" href="#money">${/^[A-Za-z]/.test(c) ? n + " " + c : c + n}</a>`, today === null ? "all-time" : `≈ ${c}${today.toFixed(2)} today so far`));
    }).catch(() => {});
    $("#seriesNote").textContent = me.series.length ? `since ${dateStr(me.series[0][0])}` : "";
    if (chartOrEmpty($("#chartTotal").parentElement, me.series, 2, "The line appears after the second data point (about 10 minutes).")) lineChart("chartTotal", me.series, "Total plays");
    if (chartOrEmpty($("#chartHourly").parentElement, me.hourly, 1, "Hourly bars appear once data spans a full hour.")) barChart("chartHourly", me.hourly, "Plays");

    $("#myTopGames").innerHTML = gamesTable(me.games.slice(0, 8), { showCreator: false, startRank: 1, compactCols: true, windows: me.games_windows });

    loadMyPlacements().catch((e) => console.error(e));
    const cats = o.charts || {};
    const trending = cats.trending || cats[Object.keys(cats)[0]] || [];
    const myIn = Object.entries(cats).flatMap(([c, l]) => l.filter((x) => x.is_mine).map((x) => `${c.replace("_", " ")} #${x.rank}`));
    $("#trendNote").textContent = myIn.length ? `You: ${myIn.join(", ")}` : "none of your games right now";
    $("#trendingList").innerHTML = compactList(trending.slice(0, 10).map((x) => ({ ...x, pos: x.rank, valueHtml: `<span class="num">${compact(x.plays)}</span><span class="span">plays</span>` })), "game");
    const wl = (w) => (!w || !w.seconds ? "collecting history" : w.complete ? "plays gained, last 24h" : `plays gained, first ${spanLabel(w.hours)} tracked`);
    $("#risingGamesNote").textContent = wl(o.top_games_windows && o.top_games_windows.d1);
    $("#risingCreatorsNote").textContent = wl(o.top_creators_windows && o.top_creators_windows.d1);
    $("#risingGames").innerHTML = compactList(o.top_games_today.filter((g) => g.d1 > 0), "game", "Appears once games have been read twice (a few hours after starting).");
    $("#risingCreators").innerHTML = compactList(o.top_creators_today.filter((c) => c.d1 > 0), "creator", "Appears once creators have been seen twice (a few hours after starting).");
  }

  // ---------- my games
  async function loadMyGames() {
    const sort = $("#myGamesSort").value;
    const j = await api(`/api/games?mine=1&limit=500&sort=${sort}`);
    const total = j.rows.reduce((s, g) => s + (g.plays || 0), 0);
    const day = j.rows.reduce((s, g) => s + (g.d1 || 0), 0);
    const w = j.windows.d1;
    $("#myGamesSub").textContent = `${j.total} public games · ${fmt(total)} plays` + (w.seconds ? ` · +${fmt(day)} ${w.complete ? "in the last 24 hours" : `in the first ${spanLabel(w.hours)} tracked`}` : "");
    $("#myGamesTable").innerHTML = windowNote(j.windows) + gamesTable(j.rows, { showCreator: false, startRank: 1, windows: j.windows, sort });
    renderMyAnalytics().catch((e) => console.error(e));
  }

  // ---------- my games: range + game focus, plays chart, plays by game, trends (from the Money data)
  const mg = { range: "7d", game: "", M: null };
  async function renderMyAnalytics() {
    if (!mg.M) { try { mg.M = await api("/api/money"); } catch (e) { mg.M = null; } }
    const M = mg.M, K = $("#mgKpis");
    if (!M || !M.ready || !M.games) { K.innerHTML = `<div class="empty">These charts appear after the next update.</div>`; return; }
    const now = M.now, HR = 3600, DY = 86400;
    const games = M.games, byId = new Map(games.map((g) => [g.game_id, g]));
    const sel = $("#mgGame");
    if (sel.options.length <= 1) sel.insertAdjacentHTML("beforeend", games.map((g) => `<option value="${esc(g.game_id)}">${esc(g.title)}</option>`).join(""));
    if (mg.game && !byId.has(mg.game)) mg.game = "";
    sel.value = mg.game;
    document.querySelectorAll("#mgRange button").forEach((b) => b.classList.toggle("on", b.dataset.r === mg.range));
    const g = mg.game ? byId.get(mg.game) : null;
    const gdays = M.days.slice(-(M.game_days || 0));
    const hourlyAll = M.hourly || [];
    const gh = (x) => (x.hourly || []).map((v, i) => [M.game_hours_start + i * HR, v]).filter((p) => p[1] !== null);
    const gd = (x) => (x.daily || []).map((v, i) => ({ day: gdays[i].day, plays: v, full: gdays[i].full })).filter((d) => d.plays !== null);
    const span = { "24h": DY, "7d": 7 * DY, "30d": 30 * DY, all: Infinity }[mg.range];
    const hourlyMode = mg.range === "24h" || mg.range === "7d";
    const sum = (a) => a.reduce((t, v) => t + (v || 0), 0);
    const inRangeH = (pts) => pts.filter((p) => p[0] >= now - span - 1);
    const inRangeD = (ds) => (span === Infinity ? ds : ds.filter((d) => d.day + DY > now - span));
    const daysOf = (x) => (x ? gd(x) : M.days);
    const hoursOf = (x) => (x ? gh(x) : hourlyAll);
    const playsIn = (x) => (hourlyMode ? sum(inRangeH(hoursOf(x)).map((p) => p[1])) : sum(inRangeD(daysOf(x)).map((d) => d.plays)));

    // KPIs
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    const RW = { "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days", all: "all tracked days" }[mg.range];
    const total = playsIn(g);
    const hrsForPeak = inRangeH(hoursOf(g)).length >= 12 ? inRangeH(hoursOf(g)) : hoursOf(g).filter((p) => p[0] >= now - 28 * DY);
    const hs = new Array(24).fill(0), hc = new Array(24).fill(0);
    for (const [t, v] of hrsForPeak) { const h = new Date(t * 1000).getHours(); hs[h] += v; hc[h] += 1; }
    const havg = hs.map((v, i) => (hc[i] ? v / hc[i] : null));
    const peakH = havg.reduce((b, v, i) => (v !== null && (b === -1 || v > havg[b]) ? i : b), -1);
    const fullDays = inRangeD(daysOf(g)).filter((d) => d.full);
    const best = fullDays.reduce((b, d) => (!b || d.plays > b.plays ? d : b), null) || daysOf(g).filter((d) => d.full).reduce((b, d) => (!b || d.plays > b.plays ? d : b), null);
    const gains = games.map((x) => ({ x, v: playsIn(x) })).sort((a, b) => b.v - a.v);
    const allTotal = mg.game ? playsIn(null) : total;
    const dstr = (ts) => new Date((ts + 43200) * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
    K.innerHTML = [
      kpi(`Plays · ${RW}`, fmt(total), usd(total) ? `≈ ${usd(total)} earned` : ""),
      kpi("Peak hour of day", peakH < 0 ? "–" : `${String(peakH).padStart(2, "0")}:00`, peakH < 0 ? "" : `≈ ${fmt(havg[peakH])} plays an hour${usdTail(havg[peakH])}`),
      kpi("Best day", best ? dstr(best.day) : "–", best ? `${fmt(best.plays)} plays${usdTail(best.plays)}` : ""),
      g ? kpi("Share of your plays", allTotal ? ((total / allTotal) * 100).toFixed(1) + "%" : "–", `of ${fmt(allTotal)} in the ${RW}`)
        : kpi("Top game", gains[0] && gains[0].v ? esc(gains[0].x.title) : "–", gains[0] && gains[0].v ? `+${fmt(gains[0].v)} plays${usdTail(gains[0].v)} · ${allTotal ? ((gains[0].v / allTotal) * 100).toFixed(0) : 0}% of all` : ""),
    ].join("");

    // plays over time
    $("#mgTimeTitle").textContent = (hourlyMode ? "Plays per hour" : "Plays per day") + (g ? ` · ${g.title}` : "");
    if (hourlyMode) {
      const pts = inRangeH(hoursOf(g));
      $("#mgTimeNote").textContent = g && mg.range === "7d" && pts.length < 100 ? "hourly data for single games covers the last 7 days" : RW;
      tChart("chMgTime", "bar", [{ label: "Plays", data: pts.map((p) => ({ x: p[0] + 1800, y: p[1] })) }], { tipFmt: (c) => `${fmt(c.parsed.y)} plays${usdTail(c.parsed.y)}` });
    } else {
      const ds = inRangeD(daysOf(g));
      $("#mgTimeNote").textContent = `${ds.length} days · today so far in lighter blue`;
      tChart("chMgTime", "bar", [{ label: "Plays", data: ds.map((d) => ({ x: d.day + 43200, y: d.plays })), colors: ds.map((d) => (d.full ? COLOR.accent : COLOR.accent + "66")) }], { days: true, tipFmt: (c) => `${fmt(c.parsed.y)} plays${usdTail(c.parsed.y)}` });
    }

    // plays by game (top 10 in range)
    const top = gains.filter((r) => r.v > 0).slice(0, 10);
    $("#mgGamesNote").textContent = `top ${top.length} · ${RW} · tap a bar to focus`;
    destroy("chMgGames");
    const el = document.getElementById("chMgGames");
    charts.chMgGames = new Chart(el, {
      type: "bar",
      data: { labels: top.map((r) => (r.x.title.length > 22 ? r.x.title.slice(0, 21) + "…" : r.x.title)), datasets: [{ data: top.map((r) => r.v), backgroundColor: top.map((r) => (r.x.game_id === mg.game ? COLOR.accent : COLOR.accent + "99")), borderRadius: 4, barPercentage: 0.8 }] },
      options: { indexAxis: "y", maintainAspectRatio: false, animation: false,
        onClick: (_, els) => { if (els.length) { const id = top[els[0].index].x.game_id; mg.game = mg.game === id ? "" : id; renderMyAnalytics(); } },
        plugins: { legend: { display: false }, tooltip: { backgroundColor: "#111827", displayColors: false, callbacks: { title: (it) => top[it[0].dataIndex].x.title, label: (c) => `+${fmt(c.parsed.x)} plays${usdTail(c.parsed.x)} · ${allTotal ? ((c.parsed.x / (mg.game ? playsIn(null) : total)) * 100).toFixed(1) : 0}% of all` } } },
        scales: { x: { beginAtZero: true, grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 4, callback: (v) => compact(v) } }, y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } } } } },
    });

    // trends (artifact rules): last 3 full days vs the 7 before, and vs the best day
    const groups = { new: [], growing: [], losing: [], fallen: [] };
    let steady = 0, small = 0;
    for (const x of games) {
      const ds = gd(x).filter((d) => d.full);
      if (ds.length < 1) continue;
      const l3 = ds.slice(-3), p7 = ds.slice(-10, -3);
      const a3 = sum(l3.map((d) => d.plays)) / l3.length;
      const a7 = p7.length ? sum(p7.map((d) => d.plays)) / p7.length : null;
      const bestDay = Math.max(...ds.map((d) => d.plays));
      const active = ds.filter((d) => d.plays > 0);
      if (a3 < 20) { small++; continue; }
      const item = { x, a3, a7, bestDay, ch: a7 ? a3 / a7 - 1 : null };
      if (active.length <= 4 && active.length && active[0].day >= ds[ds.length - 1].day - 4 * DY) groups.new.push(item);
      else if (bestDay > 0 && a3 <= bestDay * 0.25) groups.fallen.push(item);
      else if (a7 && a3 >= a7 * 1.2) groups.growing.push(item);
      else if (a7 && a3 <= a7 * 0.85) groups.losing.push(item);
      else steady++;
    }
    const G = [["growing", "Growing", "up", "20% or more above the week before"], ["new", "New", "flat", "getting plays for 4 days or less"], ["losing", "Slowly losing", "down", "15% or more below the week before"], ["fallen", "Fallen off", "down", "75% or more below its best day"]];
    $("#mgTrends").innerHTML = `<div class="trend-groups">${G.map(([k, label, cls, rule]) => {
      const list = groups[k].sort((a, b) => b.a3 - a.a3);
      return `<div class="trend-group"><div class="tg-head"><span class="ol ${cls}">${label}</span><span class="muted small">${list.length} · ${rule}</span></div>${list.length ? list.map((it) => `<button type="button" class="tg-item ${it.x.game_id === mg.game ? "on" : ""}" data-focus="${esc(it.x.game_id)}"><span class="t">${esc(it.x.title)}</span><span class="v">${fmt(it.a3)}/day${it.ch !== null && k !== "new" ? ` <b class="${it.ch >= 0 ? "up" : "down"}">${pct(it.ch)}</b>` : ""}${usd(it.a3) ? `<span class="usd">≈ ${usd(it.a3)}/day</span>` : ""}</span></button>`).join("") : `<div class="muted small tg-empty">None right now</div>`}</div>`;
    }).join("")}</div><p class="muted small" style="margin-top:8px">${steady} steady${small ? ` · ${small} under 20 plays a day left out` : ""}.</p>`;
    document.querySelectorAll("#mgTrends [data-focus]").forEach((b) => (b.onclick = () => { mg.game = mg.game === b.dataset.focus ? "" : b.dataset.focus; renderMyAnalytics(); window.scrollTo({ top: $("#mgKpis").getBoundingClientRect().top + window.scrollY - 90, behavior: "smooth" }); }));
  }
  document.querySelectorAll("#mgRange button").forEach((b) => (b.onclick = () => { mg.range = b.dataset.r; renderMyAnalytics(); }));
  $("#mgGame").addEventListener("change", (e) => { mg.game = e.target.value; renderMyAnalytics(); });

  // ---------- money (estimate: Astrocade pays per 1,000 significant plays; see tracker/money.py)
  async function loadMoney() {
    const M = await api("/api/money");
    const K = $("#moneyKpis");
    if (!M || !M.ready) {
      $("#moneyNote").textContent = M && M.error ? "The money figures couldn't be worked out in the last update. They come back with the next one." : "Money figures appear after the next update.";
      K.innerHTML = ""; return;
    }
    const S = M.settings, per = S.per_play;
    const cur = S.cur || "$";
    const money = (v, dec) => {
      if (v === null || v === undefined || !isFinite(v)) return "–";
      const d = dec ?? (Math.abs(v) < 100 ? 2 : 0);
      const n = new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
      return /^[A-Za-z]/.test(cur) ? `${n} ${cur}` : cur + n;
    };
    const $p = (plays) => (plays === null || plays === undefined ? null : plays * per);
    const days = M.days || [];
    const full = days.filter((d) => d.full);
    const sum = (a) => a.reduce((s, x) => s + (x || 0), 0);
    const last7 = full.slice(-7), last30 = full.slice(-30);
    const avg7 = last7.length ? sum(last7.map((d) => d.plays)) / last7.length : null;
    const dayMoney = avg7 === null ? null : avg7 * per;
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    const pctTxt = (a, b) => (a === null || b === null || !b ? "" : `<b class="${a >= b ? "up" : "down"}">${a >= b ? "▲" : "▼"} ${Math.abs((a / b - 1) * 100).toFixed(1)}%</b>`);
    const refDate = S.ref_at ? dateStr(S.ref_at) : "your reference reading";

    $("#moneyNote").innerHTML = `Estimate. Astrocade pays <b>${money(S.rate)}</b> per 1,000 significant plays, and <b>${(S.ratio * 100).toFixed(1)}%</b> of your plays counted as significant on ${esc(refDate)} (${compact(S.ref_sig)} of ${compact(S.ref_plays)}). That makes about <b>${money(per * 1000)}</b> per 1,000 plays. Your Astrocade dashboard has the exact figure.`;

    // month projection
    const mo = M.month || {};
    const now = M.now;
    const leftDays = mo.end ? Math.max(0, (mo.end - now) / 86400) : 0;
    const moProj = mo.plays !== null && avg7 !== null ? mo.plays + leftDays * avg7 : null;
    let next7 = null;
    try { const o = await api("/api/overview"); next7 = o && o.me && o.me.outlook && o.me.outlook.next7; } catch (e) { /* optional */ }

    const yDiff = M.today !== null && M.yesterday_same_time !== null ? pctTxt(M.today, M.yesterday_same_time) + " vs yesterday by now" : "";
    K.innerHTML = [
      kpi("Earned all-time", money(M.earned), `≈ ${compact(M.sig_now)} significant plays`),
      kpi("Today so far", money($p(M.today)), yDiff || `${fmt(M.today)} plays`),
      kpi("Yesterday", money($p(M.yesterday)), `${fmt(M.yesterday)} plays`),
      kpi("Last 7 days", money(sum(last7.map((d) => d.plays)) * per), dayMoney === null ? "" : `≈ ${money(dayMoney)} a day`),
      kpi(last30.length >= 30 ? "Last 30 days" : `Last ${last30.length} days`, money(sum(last30.map((d) => d.plays)) * per), last30.length < 30 ? "all days tracked so far" : ""),
      kpi("This month", money($p(mo.plays)), moProj === null ? "" : `≈ ${money(moProj * per)} by month end${mo.from_start ? "" : " (tracked part)"}`),
      kpi("Next 7 days", next7 ? money(next7 * per) : "–", next7 ? `expected, from the Outlook model` : "needs the Outlook model"),
      kpi("Per year at this pace", dayMoney === null ? "–" : money(dayMoney * 365), dayMoney === null ? "" : `≈ ${money(dayMoney * 30.4)} a month`),
    ].join("");

    // today
    $("#moneyTodayAt").textContent = `as of ${hourStr(now)}`;
    const f = M.forecast;
    let t = `<p class="big-line">${fmt(M.today)} plays so far today ≈ <b>${money($p(M.today))}</b>`;
    if (M.yesterday_same_time !== null) {
      const d = M.today - M.yesterday_same_time;
      t += ` – <span class="${d >= 0 ? "up" : "down"}">${fmt(Math.abs(d))} ${d >= 0 ? "more" : "fewer"}</span> than yesterday by this time`;
    }
    t += ".</p>";
    if (f) {
      t += `<p>About <b>${fmt(f.end)} plays ≈ ${money(f.end * per)}</b> by midnight (likely ${money(f.low * per)}–${money(f.high * per)})`;
      if (M.yesterday) t += `, ${pctTxt(f.end, M.yesterday)} vs yesterday's ${money(M.yesterday * per)}`;
      t += `. Tomorrow ≈ <b>${money(f.tomorrow * per)}</b> (${fmt(f.tomorrow)} plays).</p>`;
      t += `<p class="muted small">Learned from ${f.days_learned} full days: by this time a day usually has ${f.share_by_now ? Math.round(f.share_by_now * 100) + "%" : "a small part"} of its plays. Recent trend ${f.trend >= 1 ? "+" : ""}${((f.trend - 1) * 100).toFixed(0)}%.</p>`;
    } else t += `<p class="muted">The forecast appears after a few full days of history.</p>`;
    $("#moneyToday").innerHTML = t;

    // goals
    const steps = [10, 25, 50, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000, 15000, 20000, 25000, 50000, 100000];
    const goals = steps.filter((g) => g > M.earned).slice(0, 3);
    $("#moneyGoals").innerHTML = dayMoney ? `<div class="goal-list">${goals.map((g) => {
      const dleft = (g - M.earned) / dayMoney, when = new Date((now + dleft * 86400) * 1000);
      const p = Math.max(2, Math.min(100, (M.earned / g) * 100));
      return `<div class="goal"><div class="goal-top"><b>${money(g, 0)}</b><span class="muted small">${dleft < 1 ? "today" : dleft < 2 ? "tomorrow" : "in " + Math.round(dleft) + " days"} · ${when.toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span></div><div class="goal-bar"><i style="width:${p.toFixed(1)}%"></i></div></div>`;
    }).join("")}</div><p class="muted small" style="margin-top:8px">${money(M.earned)} earned so far, about ${money(dayMoney)} a day.</p>` : `<div class="empty">Needs a full day of history.</div>`;

    // per day + cumulative
    const dayPts = days.map((d) => ({ x: d.day + 43200, y: +(d.plays * per).toFixed(2) }));
    $("#moneyDailyNote").textContent = `${days.length} days tracked · today so far in lighter blue`;
    tChart("chMoneyDaily", "bar", [{ label: "Earned", data: dayPts, colors: days.map((d) => (d.full ? COLOR.accent : COLOR.accent + "66")) }],
      { days: true, yFmt: (v) => money(v, 0), tipFmt: (c) => `${money(c.parsed.y)} · ${fmt(days[c.dataIndex].plays)} plays${days[c.dataIndex].full ? "" : " (so far)"}` });
    let run = M.earned;
    const cum = [];
    for (let i = days.length - 1; i >= 0; i--) { cum.push({ x: Math.min(days[i].day + 86400, now), y: +run.toFixed(2) }); run -= days[i].plays * per; }
    cum.reverse();
    tChart("chMoneyCum", "line", [{ label: "Earned all-time", data: cum }], { yFmt: (v) => money(v, 0), tipFmt: (c) => `Earned all-time: ${money(c.parsed.y)}`, days: true });

    // by game
    const gdays = days.slice(-(M.game_days || 30));
    const gfull = gdays.map((d) => d.full);
    const rows = (M.games || []).map((g) => {
      const dl = g.daily || [];
      const fullVals = dl.filter((_, i) => gfull[i]);
      const l7 = fullVals.slice(-7);
      const y = fullVals.length ? fullVals[fullVals.length - 1] : null;
      return { ...g, all: g.plays * per, y: y === null ? null : y * per, w: l7.length ? sum(l7) * per : null, perDay: l7.length ? (sum(l7) / l7.length) * per : null, spark: fullVals.slice(-30) };
    });
    const tot7 = sum(rows.map((r) => r.w));
    rows.sort((a, b) => (b.w || 0) - (a.w || 0) || b.all - a.all);
    const spark = (vals) => {
      const v = vals.map((x) => x || 0); if (v.length < 2) return "";
      const max = Math.max(...v, 1), w = 90, h = 22;
      const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 2 - x / max * (h - 4)).toFixed(1)}`).join(" ");
      return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${COLOR.accent}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    };
    $("#moneyGamesNote").textContent = `${rows.length} games · sorted by the last 7 days`;
    const shown = rows.filter((r) => r.all >= 0.01);
    $("#moneyGames").innerHTML = shown.length ? tbl(`<th>Game</th><th class="r">Earned all-time</th><th class="r">Yesterday</th><th class="r">Last 7 days</th><th class="r">Per day</th><th class="r">Share</th><th class="hide-sm">Last ${Math.min(30, gfull.filter(Boolean).length)} days</th>`,
      shown.map((r) => `<tr class="click" data-game="${esc(r.game_id)}"><td>${esc(r.title)}</td><td class="r num">${money(r.all)}</td><td class="r num">${money(r.y)}</td><td class="r num">${money(r.w)}</td><td class="r num">${money(r.perDay)}</td><td class="r num">${tot7 && r.w !== null ? ((r.w / tot7) * 100).toFixed(1) + "%" : "–"}</td><td class="hide-sm">${spark(r.spark)}</td></tr>`).join("")) +
      `<p class="muted small" style="margin-top:8px">Per game the same rate is applied to every play, so the games add up to roughly, not exactly, the all-time total.</p>` : `<div class="empty">No games yet.</div>`;

    // hours, weekdays, weekly rhythm (local time of the viewer)
    const recent = (M.hourly || []).filter((h) => h[0] >= now - 28 * 86400);
    const hs = new Array(24).fill(0), hc = new Array(24).fill(0);
    const ws = Array.from({ length: 7 }, () => new Array(6).fill(0)), wc = Array.from({ length: 7 }, () => new Array(6).fill(0));
    for (const [ts, p] of recent) {
      const d = new Date(ts * 1000), hr = d.getHours(), wd = (d.getDay() + 6) % 7;
      hs[hr] += p; hc[hr] += 1; ws[wd][Math.floor(hr / 4)] += p; wc[wd][Math.floor(hr / 4)] += 1;
    }
    const hAvg = hs.map((s, i) => (hc[i] ? (s / hc[i]) * per : 0));
    const best = hAvg.indexOf(Math.max(...hAvg));
    $("#moneyHoursNote").textContent = recent.length ? `average earned per hour, last ${Math.round(recent.length / 24)} days · best ${best}:00–${(best + 1) % 24}:00` : "";
    simpleBars("chMoneyHours", hAvg.map((_, i) => i + ":00"), hAvg.map((v) => +v.toFixed(3)), { yFmt: (v) => money(v), tip: (v, i) => `${money(v)} an hour on average · ${fmt(hc[i] ? hs[i] / hc[i] : 0)} plays`, highlight: (i) => i === best });
    const WDN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const wdS = new Array(7).fill(0), wdC = new Array(7).fill(0);
    for (const d of full) { const wd = (new Date((d.day + 43200) * 1000).getDay() + 6) % 7; wdS[wd] += d.plays; wdC[wd] += 1; }
    const wdAvg = wdS.map((s, i) => (wdC[i] ? (s / wdC[i]) * per : 0));
    const bestWd = wdAvg.indexOf(Math.max(...wdAvg));
    $("#moneyWdNote").textContent = full.length ? `average per full day · ${full.length} days tracked` : "";
    simpleBars("chMoneyWd", WDN, wdAvg.map((v) => +v.toFixed(2)), { yFmt: (v) => money(v, 0), tip: (v, i) => `${money(v)} on an average ${WDN[i]} · ${wdC[i]} day${wdC[i] === 1 ? "" : "s"}`, highlight: (i) => i === bestWd && wdC[i] > 0 });
    const cells = ws.map((r, w) => r.map((s, b) => (wc[w][b] ? (s / wc[w][b]) * per : null)));
    const hi = Math.max(...cells.flat().filter((v) => v !== null), 0.0001);
    const blocks = ["0–4", "4–8", "8–12", "12–16", "16–20", "20–24"];
    $("#moneyHeat").innerHTML = recent.length ? `<div class="table-wrap"><table class="heat"><thead><tr><th></th>${blocks.map((b) => `<th>${b}</th>`).join("")}</tr></thead><tbody>${cells.map((row, w) => `<tr><th>${WDN[w]}</th>${row.map((v) => {
      const a = v === null ? 0 : Math.max(0.08, v / hi);
      return `<td style="background:rgba(42,120,214,${a.toFixed(2)});color:${a > 0.55 ? "#fff" : "inherit"}">${v === null ? "" : money(v)}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>` : `<div class="empty">Fills in as the tracker runs.</div>`;

    $("#moneyMethod").innerHTML = `
      <p><b>Rate.</b> Astrocade pays per 1,000 <i>significant</i> plays. The tracker only sees total plays, so it uses one reading from your Astrocade dashboard (${esc(refDate)}: ${fmt(S.ref_plays)} plays, ${fmt(S.ref_sig)} significant, ${money(S.rate)} per 1,000 significant). Plays since then count as significant at that same ${(S.ratio * 100).toFixed(1)}%.</p>
      <p><b>All-time.</b> The significant plays from that reading, plus ${(S.ratio * 100).toFixed(1)}% of every play since.</p>
      <p><b>Days.</b> Calendar days in Berlin time, read from the play counts the tracker saves about every 30 minutes. Today is counted up to the last update.</p>
      <p><b>Today's forecast.</b> How much of a normal day's plays usually arrive by this time (learned from the last 14 full days), blended with the average of the last 7 days. Tomorrow is the 7-day average, nudged by the trend of the last 3 days.</p>
      <p><b>Next 7 days.</b> The plays the Outlook model expects for your games, at the same rate.</p>
      <p><b>Best hours and weekdays.</b> Averages over the last 4 weeks, shown in your device's time zone.</p>
      <p>To update the rate or the reading, give Claude the latest numbers from your Astrocade dashboard.</p>`;
  }

  // ---------- games ranking
  async function loadGames() {
    const q = encodeURIComponent($("#gamesSearch").value.trim());
    const sort = $("#gamesSort").value;
    const j = await api(`/api/games?sort=${sort}&q=${q}&limit=${PAGE}&offset=${state.gamesOffset}`);
    $("#gamesSub").textContent = `${fmt(j.total)} games with data. Your games are highlighted.`;
    $("#gamesTable").innerHTML = windowNote(j.windows) + gamesTable(j.rows, { startRank: sort === "plays" && !q ? null : state.gamesOffset + 1, windows: j.windows, sort });
    pager("#gamesPager", j.total, state.gamesOffset, (off) => { state.gamesOffset = off; loadGames(); });
  }

  // ---------- creators ranking
  async function loadCreators() {
    const q = encodeURIComponent($("#creatorsSearch").value.trim());
    const sort = $("#creatorsSort").value;
    const j = await api(`/api/creators?sort=${sort}&q=${q}&limit=${PAGE}&offset=${state.creatorsOffset}`);
    $("#creatorsSub").textContent = q ? `${fmt(j.total)} creator${j.total === 1 ? "" : "s"} with "${$("#creatorsSearch").value.trim()}" in the name` : `${fmt(j.total)} creators found so far. Ranked by their Astrocade total plays.`;
    $("#creatorsTable").innerHTML = windowNote(j.windows) + creatorsTable(j.rows, state.me, j.windows, sort);
    pager("#creatorsPager", j.total, state.creatorsOffset, (off) => { state.creatorsOffset = off; loadCreators(); });
  }

  function pager(sel, total, offset, go) {
    const el = $(sel);
    if (total <= PAGE) { el.innerHTML = ""; return; }
    el.innerHTML = `<span>${fmt(offset + 1)}–${fmt(Math.min(total, offset + PAGE))} of ${fmt(total)}</span>
      <span class="btns"><button class="btn" data-p="prev" ${offset === 0 ? "disabled" : ""}>Previous</button><button class="btn" data-p="next" ${offset + PAGE >= total ? "disabled" : ""}>Next</button></span>`;
    el.querySelector('[data-p="prev"]').onclick = () => go(Math.max(0, offset - PAGE));
    el.querySelector('[data-p="next"]').onclick = () => go(offset + PAGE);
  }

  // ---------- creator economy (public data; tracker/creators_insight.py)
  const ECO = { board: "biggest" };
  async function loadEconomy() {
    const E = ECO.E || (ECO.E = await api("/api/economy"));
    if (!E || !E.ready) { $("#ecoKpis").innerHTML = `<div class="empty">The creator economy appears after the next full update.</div>`; return; }
    const cur = E.cur || "$", per = E.rate || 0;
    const em = (plays, dec) => {
      if (!per || plays == null) return "–";
      const v = plays * per, a = Math.abs(v), d = dec ?? (a < 10 ? 2 : 0);
      const nn = a >= 1e6 ? (v / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M" : a >= 1e4 ? (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K" : new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
      return /^[A-Za-z]/.test(cur) ? nn + " " + cur : cur + nn;
    };
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    $("#ecoSub").textContent = `${fmt(E.total)} creators on Astrocade · updated ${ago(E.built)}`;
    const per1k = /^[A-Za-z]/.test(cur) ? (per * 1000).toFixed(2) + " " + cur : cur + (per * 1000).toFixed(2);
    $("#ecoNote").innerHTML = `Earnings are an estimate: about <b>${per1k}</b> per 1,000 plays, applied to every creator. "Top Creator" means 1M+ total plays — Astrocade has no official badge, so this page defines the tiers. Plays and followers are real, straight from Astrocade.`;
    const topTier = E.tiers.find((t) => t.key === "top");
    $("#ecoKpis").innerHTML = [
      kpi("Creators", fmt(E.total), `${fmt(E.with_games)} with a public game`),
      kpi("Earning money", fmt(E.earning_any), `${((E.earning_any / E.total) * 100).toFixed(0)}% of all creators (est.)`),
      kpi("Top Creators", fmt(E.top_count), `1M+ plays · top ${((E.top_count / E.total) * 100).toFixed(1)}%`),
      kpi("Paid to creators", em(E.total_plays, 0), "all-time, est. at your rate"),
    ].join("");

    // your rank
    if (E.me) {
      const m = E.me;
      $("#ecoMe").innerHTML = `<div class="card eco-me"><div class="eco-me-head"><div><div class="muted small">Your place in the economy</div><div class="eco-me-tier">${esc(m.tier)}</div></div><div class="eco-me-rank"><div class="eco-me-rankn">#${fmt(m.rank)}</div><div class="muted small">of ${fmt(E.total)} · top ${(100 - m.pct).toFixed(1)}%</div></div></div>
        <div class="eco-me-grid">
          <div><div class="muted small">Total plays</div><b>${fmt(m.plays)}</b></div>
          <div><div class="muted small">Earned (est.)</div><b>${em(m.plays)}</b></div>
          <div><div class="muted small">Followers</div><b>${fmt(m.foll)}</b><span class="muted small"> · #${fmt(m.foll_rank)}</span></div>
          <div><div class="muted small">Games</div><b>${fmt(m.games)}</b></div>
        </div>
        ${m.to_next_plays ? `<p class="muted small" style="margin:10px 0 0">${fmt(m.to_next_plays)} plays (≈ ${em(m.to_next_plays)}) to the next tier.</p>` : `<p class="muted small" style="margin:10px 0 0">You're in the top tier. 🏆</p>`}</div>`;
    } else $("#ecoMe").innerHTML = "";

    // the ladder
    const maxC = Math.max(...E.tiers.map((t) => t.count));
    const myTier = E.me && E.me.tier;
    $("#ecoLadderNote").textContent = "counts are cumulative — a Legend is also a Top Creator";
    $("#ecoLadder").innerHTML = `<div class="ladder">${E.tiers.filter((t) => t.key !== "new").map((t) => `
      <div class="rung ${t.label === myTier ? "mine" : ""}">
        <div class="rung-l"><b>${esc(t.label)}</b><span class="muted small">${t.min_plays >= 1e6 ? (t.min_plays / 1e6) + "M" : compact(t.min_plays)}+ plays${t.label === myTier ? " · you" : ""}</span></div>
        <div class="rung-bar"><i style="width:${Math.max(3, (t.count / maxC) * 100)}%"></i></div>
        <div class="rung-n"><b>${fmt(t.count)}</b></div>
      </div>`).join("")}</div>`;

    // who earns money (funnel)
    $("#ecoEarn").innerHTML = `<div class="funnel">${E.earn_dist.map((d) => `
      <div class="fn-row"><span class="fn-l">${/^[A-Za-z]/.test(cur) ? fmt(d.usd) + " " + cur : cur + fmt(d.usd)}+</span>
        <span class="fn-bar"><i style="width:${(d.count / E.earn_dist[0].count * 100).toFixed(1)}%"></i></span>
        <span class="fn-n">${fmt(d.count)}</span></div>`).join("")}</div>
      <p class="muted small" style="margin-top:8px">Creators who have earned at least that much, all-time (estimate).</p>`;

    // plays distribution chart + list
    simpleBars("chEcoPlays", E.play_dist.map((d) => d.min >= 1e6 ? (d.min / 1e6) + "M+" : compact(d.min) + "+"), E.play_dist.map((d) => d.count),
      { yFmt: (v) => compact(v), tip: (v, i) => `${fmt(v)} creators with ${E.play_dist[i].min >= 1e6 ? (E.play_dist[i].min / 1e6) + "M" : compact(E.play_dist[i].min)}+ plays` });
    $("#ecoPlaysList").innerHTML = "";

    // cohorts
    const mlbl = (E.milestone >= 1e6 ? (E.milestone/1e6)+"M" : compact(E.milestone));
    $("#ecoCohortNote").textContent = `${fmt(E.milestone_count)} creators past ${mlbl}`;
    $("#ecoCohortLead").innerHTML = `Of the <b>${fmt(E.milestone_count)}</b> creators who've passed <b>${mlbl} plays</b> — about where earnings begin on Astrocade — how long they've been making games, counting from the first game the tracker has seen. Most got there fast: the median started about <b>${E.median_top_age >= 365 ? (E.median_top_age / 365).toFixed(1) + " years" : Math.round(E.median_top_age / 30) + " months"}</b> ago.`;
    const cows = E.cohorts;
    simpleBars("chEcoCohorts", cows.map((c) => c.label), cows.map((c) => c.count),
      { yFmt: (v) => fmt(v), tip: (v, i) => `${fmt(v)} creators${cows[i].days ? ` reached ${mlbl} within ${cows[i].label} of their first game` : " took over a year"}`, highlight: (i) => i < 3 });
    $("#ecoCohortFoot").textContent = "This is an upper bound: the tracker sees a creator only from their earliest recorded game, so some reached the top even faster than shown.";

    // leaderboards
    const BOARDS = [["biggest", "Biggest"], ["fastest", "Fastest climbers"], ["young_top", "Fastest to 100K"], ["most_followed", "Most followed"], ["hottest", "Hottest this week"]];
    const avail = BOARDS.filter(([k]) => (E.boards[k] || []).length);
    if (!avail.some(([k]) => k === ECO.board)) ECO.board = avail[0][0];
    $("#ecoBoardChips").innerHTML = avail.map(([k, l]) => `<button type="button" class="chip ${ECO.board === k ? "on" : ""}" data-eb="${k}">${l}</button>`).join("");
    document.querySelectorAll("#ecoBoardChips [data-eb]").forEach((b) => (b.onclick = () => { ECO.board = b.dataset.eb; renderEcoBoard(E, em); }));
    renderEcoBoard(E, em);
  }
  function renderEcoBoard(E, em) {
    document.querySelectorAll("#ecoBoardChips [data-eb]").forEach((b) => b.classList.toggle("on", b.dataset.eb === ECO.board));
    const rows = E.boards[ECO.board] || [], me = state.me || "";
    const notes = { biggest: "ranked by total plays", fastest: "average plays a day since their first game (250k+ plays)", young_top: "newest accounts to pass 100K plays — got there fastest", most_followed: "ranked by followers", hottest: "biggest play gains in the last 7 days" };
    $("#ecoBoardNote").textContent = notes[ECO.board] || "";
    const extra = ECO.board === "fastest" ? `<th class="r">Plays / day</th>` : ECO.board === "hottest" ? `<th class="r">+7 days</th>` : ECO.board === "most_followed" ? "" : "";
    const col = (r) => ECO.board === "fastest" ? `<td class="r num"><b>${fmt(r.ppd)}</b>${usd(r.ppd) ? `<span class="usd">≈ ${usd(r.ppd)}/day</span>` : ""}</td>`
      : ECO.board === "hottest" ? `<td class="r num"><b>+${fmt(r.d7)}</b>${usd(r.d7) ? `<span class="usd">≈ ${usd(r.d7)}</span>` : ""}</td>` : "";
    $("#ecoBoard").innerHTML = tbl(
      `<th class="rank">#</th><th>Creator</th><th class="r">Plays</th><th class="r">Earned</th>${ECO.board === "most_followed" ? `<th class="r">Followers</th>` : ""}${extra}<th class="r hide-sm">Age</th>`,
      rows.map((r, i) => `<tr class="click ${r.u === me ? "mine" : ""}" data-creator="${esc(r.u)}">
        <td class="rank">${i + 1}</td>
        <td><div class="game-cell" style="min-width:130px">${img(r.avatar, "avatar sm")}<span class="t">@${esc(r.u)}</span>${r.u === me ? '<span class="badge you">You</span>' : ""}</div></td>
        <td class="r num">${fmt(r.plays)}</td>
        <td class="r num">${em(r.plays)}</td>
        ${ECO.board === "most_followed" ? `<td class="r num">${fmt(r.foll)}</td>` : ""}
        ${col(r)}
        <td class="r muted hide-sm">${r.age != null ? (r.age >= 365 ? (r.age / 365).toFixed(1) + "y" : r.age >= 30 ? Math.round(r.age / 30) + "mo" : r.age + "d") : "–"}</td></tr>`).join(""));
  }

  // ---------- export my data (client-side; works on the locked static site)
  function _crc32(bytes) {
    let t = _crc32.t;
    if (!t) { t = _crc32.t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } }
    let crc = -1; for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ t[(crc ^ bytes[i]) & 0xFF]; return (crc ^ -1) >>> 0;
  }
  function _storeZip(files) {  // store-only ZIP, no dependency
    const u16 = (n) => [n & 255, (n >> 8) & 255], u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
    const chunks = [], central = []; let offset = 0;
    for (const f of files) {
      const name = new TextEncoder().encode(f.name), data = f.data, crc = _crc32(data);
      const local = [].concat([0x50, 0x4b, 0x03, 0x04], u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      chunks.push(new Uint8Array(local), name, data);
      const cen = [].concat([0x50, 0x4b, 0x01, 0x02], u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset));
      central.push(new Uint8Array(cen), name);
      offset += local.length + name.length + data.length;
    }
    let cenSize = 0; central.forEach((c) => (cenSize += c.length));
    const eocd = [].concat([0x50, 0x4b, 0x05, 0x06], u16(0), u16(0), u16(files.length), u16(files.length), u32(cenSize), u32(offset), u16(0));
    return new Blob([...chunks, ...central, new Uint8Array(eocd)], { type: "application/zip" });
  }
  const _cell = (v) => (v == null ? "" : /[",\n]/.test("" + v) ? '"' + ("" + v).replace(/"/g, '""') + '"' : "" + v);
  const _csv = (rows) => rows.map((r) => r.map(_cell).join(",")).join("\n");
  const _iso = (t) => (t ? new Date(t * 1000).toISOString() : "");
  async function exportMyData(btn) {
    const old = btn.textContent; btn.disabled = true; btn.textContent = "Preparing…";
    try {
      const enc = new TextEncoder();
      const ov = await api("/api/overview"), me = ov.me;
      const gj = await api("/api/games?mine=1&limit=1000"), games = gj.rows || [];
      let money = null; try { money = await api("/api/money"); } catch (e) {}
      const per = money && money.ready ? money.settings.per_play : 0;
      const gHead = ["title", "game_id", "plays", "est_earnings_usd", "likes", "shares", "comments", "remixes", "review_status", "is_remix", "has_leaderboard", "rank", "first_published", "created_at", "last_hour", "last_24h", "last_7d"];
      const gRows = games.map((g) => [g.title, g.game_id, g.plays, per ? (g.plays * per).toFixed(2) : "", g.likes, g.shares, g.comments, g.remix_count, g.review_status, g.is_remix ? 1 : 0, g.has_leaderboard ? 1 : 0, g.rank, _iso(g.first_published), _iso(g.created_at), g.h1, g.d1, g.d7]);
      btn.textContent = "Reading history…";
      const hist = [["game_id", "title", "timestamp_iso", "unix", "plays"]];
      const perGameSeries = {};
      for (const g of games) {
        try { const d = await api(`/api/game/${g.game_id}`); perGameSeries[g.game_id] = d.series || []; for (const pt of d.series || []) hist.push([g.game_id, g.title, _iso(pt[0]), pt[0], pt[1]]); } catch (e) {}
      }
      btn.textContent = "Reading categories…";
      let cats = null; try { cats = await api("/api/categories"); } catch (e) {}
      const mineCat = (cats && cats.mine) || { now: [], history: [], best_ever: [], hours: 0, days: 0 };
      const nowMap = {}; for (const nn of mineCat.now || []) nowMap[nn.game_id + "|" + nn.category] = nn.rank;
      const catHead = ["game_id", "title", "category", "label", "best_rank", "currently_listed", "current_rank", "first_seen", "last_seen"];
      const catRows = (mineCat.history || []).map((c) => [c.game_id, c.title, c.category, c.label, c.best_rank, (c.game_id + "|" + c.category) in nowMap ? "yes" : "no", nowMap[c.game_id + "|" + c.category] ?? "", _iso(c.first_ts), _iso(c.last_ts)]);
      const insights = {}; for (const k of ["audience", "comments", "updates", "timing", "gaps", "launches", "categories", "trends"]) { try { insights[k] = await api("/api/insights/" + k); } catch (e) {} }
      const tot = [["timestamp_iso", "unix", "total_plays"], ...(me.series || []).map((p) => [_iso(p[0]), p[0], p[1]])];
      const foll = [["timestamp_iso", "unix", "followers"], ...(me.followers_series || []).map((p) => [_iso(p[0]), p[0], p[1]])];
      const account = {
        exported_at: new Date().toISOString(), source: "Astrocade Tracker", username: me.username, owner_id: me.owner_id,
        total_plays: me.total_plays, followers: me.followers, following: me.followees, friends: me.friends, games_count: me.games,
        rank_by_plays: me.rank, rank_by_followers: me.rank_followers, creators_total: me.creators_total,
        estimated_earnings_usd: money && money.ready ? money.earned : null,
        earnings_rate_per_1000_plays: per ? +(per * 1000).toFixed(4) : null,
        games: games.map((g) => ({ ...g, play_history: perGameSeries[g.game_id] || [] })),
        total_plays_history: me.series || [], followers_history: me.followers_series || [],
        categories: { now: mineCat.now || [], history: mineCat.history || [], best_ever: mineCat.best_ever || [], hours_in_categories: mineCat.hours, days_tracked: mineCat.days },
        insights,
      };
      const readme = ["Astrocade Tracker — your data export", "Exported: " + new Date().toISOString(), "", "Files:",
        "- account.json: everything about your account (games + full play history + totals).",
        "- games.csv: one row per game, with likes, shares, comment and remix counts, and estimated earnings.",
        "- categories.csv: every category your games have appeared in, with best rank and dates.",
        "- play_history_by_game.csv: every recorded play-count snapshot, per game.",
        "- total_plays_history.csv: your account's total plays over time.",
        "- followers_history.csv: your follower count over time.", "",
        "account.json also holds your category placements and the Insights analyses (audience, comment themes, updates, timing).",
        "Note: likes/shares/comments are current totals (Astrocade keeps no history for them); only play counts and followers have a time series.",
        "Play counts and timestamps are from Astrocade. Earnings are an estimate at your rate.",
        "Times are UTC (ISO 8601) plus the raw unix seconds."].join("\n");
      const file = (n, str) => ({ name: n, data: enc.encode(str) });
      const blob = _storeZip([
        file("account.json", JSON.stringify(account, null, 2)),
        file("games.csv", _csv([gHead, ...gRows])),
        file("categories.csv", _csv([catHead, ...catRows])),
        file("play_history_by_game.csv", _csv(hist)),
        file("total_plays_history.csv", _csv(tot)),
        file("followers_history.csv", _csv(foll)),
        file("README.txt", readme),
      ]);
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = `astrocade-data-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 15000);
      btn.textContent = "Downloaded ✓"; setTimeout(() => { btn.textContent = old; btn.disabled = false; }, 2500);
    } catch (e) {
      btn.textContent = old; btn.disabled = false; alert("Export failed: " + (e && e.message ? e.message : e));
    }
  }
  { const b = document.getElementById("exportBtn"); if (b) b.addEventListener("click", (e) => exportMyData(e.currentTarget)); }

  // ---------- categories
  const placementChip = (p) => `<span class="chip ${p.rank <= 3 ? "top" : ""}" data-game="${p.game_id}">${p.thumbnail ? `<img src="${esc(sized(p.thumbnail, 80))}" alt="">` : `<span class="ph"></span>`}<span><span class="rk">#${p.rank}</span> ${esc(p.label)}</span><span class="muted">· ${esc(p.title)}</span></span>`;

  function placementsNow(mine) {
    if (mine.now.length) return `<div class="chips">${mine.now.map(placementChip).join("")}</div>`;
    const best = mine.best_ever.slice(0, 4).map((b) => `${esc(b.label)} #${b.best_rank}`).join(", ");
    return `<div class="empty left">None of your games is in a category right now.${best ? ` Best ever: ${best}.` : ""}</div>`;
  }

  async function loadMyPlacements() {
    const c = await api("/api/categories");
    $("#myPlacements").innerHTML = placementsNow(c.mine) +
      (c.my_leader_row ? `<p class="muted small" style="margin-top:10px">You are <b>#${c.my_leader_row.position}</b> of ${fmt(c.leaders_total)} creators by category presence · ≈${fmt(c.mine.hours)} hours in categories in the last 7 days.</p>` : "");
  }

  async function loadCategories() {
    const c = await api("/api/categories");
    const latest = Math.max(0, ...c.categories.map((x) => x.ts));
    $("#catsSub").textContent = `${c.categories.length} categories on Astrocade, each showing its top 20 games. Read every ${c.cycle_minutes} minutes · updated ${ago(latest)}.`;
    $("#catMineNow").innerHTML = placementsNow(c.mine);
    $("#catMineHours").textContent = c.mine.history.length ? `≈${fmt(c.mine.hours)} hours in categories` : "";
    $("#catMineHistory").innerHTML = c.mine.history.length ? `<div class="table-wrap"><table><thead><tr><th>Game</th><th>Category</th><th class="r">Best rank</th><th class="r">≈ Hours in it</th><th class="r">Last seen</th></tr></thead><tbody>${
      c.mine.history.map((h) => `<tr class="click" data-game="${h.game_id}"><td><div class="game-cell">${img(h.thumbnail, "thumb")}<span class="t">${esc(h.title)}</span></div></td><td>${esc(h.label)}</td><td class="r num"><b>#${h.best_rank}</b></td><td class="r num">${h.hours < 10 ? Math.round(h.hours * 10) / 10 : fmt(h.hours)}</td><td class="r muted">${ago(h.last_ts)}</td></tr>`).join("")
    }</tbody></table></div>` : `<div class="empty left">No category placements in the last 7 days.</div>`;

    const me = state.me || "";
    $("#leadersNote").textContent = c.my_leader_row ? `you are #${c.my_leader_row.position} of ${fmt(c.leaders_total)}` : "";
    const lrows = [...c.leaders];
    if (c.my_leader_row && !lrows.some((r) => r.username === c.my_leader_row.username)) lrows.push(c.my_leader_row);
    $("#catLeaders").innerHTML = `<div class="table-wrap"><table><thead><tr><th class="rank">#</th><th>Creator</th><th class="r">In categories now</th><th>Where</th><th class="r">≈ Hours, 7 days</th><th class="r">Best rank</th></tr></thead><tbody>${
      lrows.slice(0, 25).concat(lrows.length > 25 && c.my_leader_row && c.my_leader_row.position > 25 ? [c.my_leader_row] : []).map((r) => `
        <tr class="click ${r.username === me ? "mine" : ""}" data-creator="${esc(r.username)}">
          <td class="rank">${r.position}</td>
          <td><div class="game-cell" style="min-width:140px">${img(r.avatar, "avatar sm")}<span class="t">@${esc(r.username)}</span>${r.username === me ? '<span class="badge you">You</span>' : ""}</div></td>
          <td class="r num"><b>${r.placements_now}</b></td>
          <td title="${esc(r.categories_now.join(", "))}">${r.categories_now.slice(0, 2).map((x) => `<span class="pill">${esc(x)}</span>`).join("")}${r.categories_now.length > 2 ? `<span class="pill">+${r.categories_now.length - 2}</span>` : ""}</td>
          <td class="r num">${fmt(r.hours_week)}</td>
          <td class="r num">${r.best_rank_week ? "#" + r.best_rank_week : "–"}</td>
        </tr>`).join("")
    }</tbody></table></div>`;

    $("#catGrid").innerHTML = c.categories.map((cat) => `
      <div class="card cat-card">
        <div class="card-head"><h2>${esc(cat.label)}</h2>${cat.mine ? `<span class="badge you">You ×${cat.mine}</span>` : ""}</div>
        <div class="meta"><span>${cat.top_creator ? `Most: <a class="link" href="#" data-creator="${esc(cat.top_creator.username)}">@${esc(cat.top_creator.username)}</a> (${cat.top_creator.games} games)` : `${cat.items.length} games`}</span><span>${ago(cat.ts)}</span></div>
        <div class="cat-list" data-cat="${cat.slug}">${catList(cat.items.slice(0, 8))}</div>
        ${cat.items.length > 8 ? `<a class="link more" href="#" data-expand="${cat.slug}">Show all ${cat.items.length}</a>` : ""}
      </div>`).join("");
    state.catData = Object.fromEntries(c.categories.map((x) => [x.slug, x]));
  }
  const catList = (items) => compactList(items.map((x) => ({ ...x, pos: x.rank, valueHtml: `<span class="num">${compact(x.plays)}</span><span class="span">plays</span>` })), "game");
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-expand]");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    const cat = state.catData && state.catData[a.dataset.expand];
    if (!cat) return;
    a.previousElementSibling.innerHTML = catList(cat.items);
    a.remove();
  }, true);

  // ---------- site traffic
  const SERIES = ["#2a78d6", "#eb6834", "#1baf7a"];
  const dayTs = (d) => Math.floor(new Date(d + "T00:00:00").getTime() / 1000);
  const dayLabel = (v) => new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });

  function tChart(id, kind, datasets, { reverse = false, days = false, yFmt = compact, tipFmt = null, legend = false } = {}) {
    destroy(id);
    const el = document.getElementById(id);
    const box = el.parentElement;
    box.querySelector(".empty")?.remove();
    const pts = datasets.flatMap((d) => d.data);
    if (pts.length < (kind === "bar" ? 1 : 2)) {
      el.style.display = "none";
      box.insertAdjacentHTML("beforeend", `<div class="empty">Not enough data yet – this fills in as the tracker runs.</div>`);
      return;
    }
    el.style.display = "";
    const xs = pts.map((p) => p.x);
    const pad = kind === "bar" ? 43200 : 0;
    charts[id] = new Chart(el, {
      type: kind,
      data: {
        datasets: datasets.map((d, i) => ({
          label: d.label, data: d.data, borderColor: d.color || SERIES[i], pointBackgroundColor: d.color || SERIES[i],
          backgroundColor: kind === "bar" ? (d.colors || d.color || SERIES[i]) : datasets.length === 1 ? COLOR.accentFill : "transparent",
          fill: kind !== "bar" && datasets.length === 1, borderWidth: 2, tension: 0.25, spanGaps: false,
          pointRadius: d.data.length < 40 ? 3 : 0, pointHoverRadius: 5,
          borderRadius: kind === "bar" ? { topLeft: 4, topRight: 4 } : 0, borderSkipped: "bottom", barPercentage: 0.8, categoryPercentage: 0.9,
        })),
      },
      options: {
        maintainAspectRatio: false, animation: false, interaction: { mode: "nearest", axis: "x", intersect: false },
        plugins: {
          legend: { display: legend, position: "top", align: "end", labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } },
          tooltip: { ...tooltipOpts((c) => tipFmt ? tipFmt(c) : `${c.dataset.label}: ${fmt(c.parsed.y)}`), callbacks: {
            title: (it) => (days ? new Date(it[0].parsed.x * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : timeStr(it[0].parsed.x)),
            label: (c) => (tipFmt ? tipFmt(c) : `${c.dataset.label}: ${fmt(c.parsed.y)}${/plays/i.test(c.dataset.label || "") ? usdTail(c.parsed.y) : ""}`) } },
        },
        scales: {
          x: { type: "linear", min: Math.min(...xs) - pad, max: Math.max(...xs) + pad, grid: { display: false }, border: { color: COLOR.grid },
               ticks: { maxTicksLimit: 7, callback: (v) => (days || Math.max(...xs) - Math.min(...xs) > 2 * 86400 ? dayLabel(v) : hourStr(v)) } },
          y: { reverse, beginAtZero: kind === "bar", grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => yFmt(v) } },
        },
      },
    });
  }

  const arrow = (v, betterUp = true) => (v === null || v === undefined ? "" : `<b class="${(v >= 0) === betterUp ? "up" : "down"}">${v >= 0 ? "▲" : "▼"} ${Math.abs(v).toFixed(1)}%</b>`);

  // ---------- outlook
  // bars: actual plays per day (last 7) and expected (next 7), with a shaded likely range
  function forecastChart(id, history, path, endTs) {
    destroy(id);
    const el = document.getElementById(id);
    if (!el) return;
    const box = el.parentElement;
    box.querySelector(".empty")?.remove();
    if (!path || !path.length) {
      el.style.display = "none";
      box.insertAdjacentHTML("beforeend", `<div class="empty">The forecast appears after about a day of history.</div>`);
      return;
    }
    el.style.display = "";
    const past = (history || []).map((h) => ({ x: h[0] - 43200, y: h[1] }));
    const fut = path.map((p) => ({ x: endTs + (p[0] - 0.5) * 86400, y: p[1], lo: p[2], hi: p[3] }));
    const join = past.length ? [{ x: past[past.length - 1].x, y: past[past.length - 1].y }] : [];
    const xs = past.concat(fut).map((p) => p.x);
      // keep the bars readable: a very wide likely-range is cut off at the top
      const yRaw = Math.max(1, ...past.map((p) => p.y), ...fut.map((p) => p.y)) * 1.5;
      const yE = 10 ** Math.floor(Math.log10(yRaw));
      const yMax = Math.ceil((yRaw / yE) * 2) / 2 * yE;
    charts[id] = new Chart(el, {
      data: {
        datasets: [
          { type: "bar", label: "Plays", data: past, backgroundColor: COLOR.accent, borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: "bottom", barPercentage: 0.75, categoryPercentage: 1, order: 2 },
          { type: "bar", label: "Expected", data: fut, backgroundColor: "rgba(42,120,214,.28)", borderColor: "rgba(42,120,214,.75)", borderWidth: { top: 2, left: 0, right: 0, bottom: 0 }, borderSkipped: "bottom", barPercentage: 0.75, categoryPercentage: 1, order: 2 },
          { type: "line", label: "High", data: join.concat(fut.map((p) => ({ x: p.x, y: p.hi }))), borderColor: "rgba(42,120,214,0)", pointRadius: 0, pointHoverRadius: 0, fill: false, tension: 0.3, order: 1 },
          { type: "line", label: "Low", data: join.concat(fut.map((p) => ({ x: p.x, y: p.lo }))), borderColor: "rgba(42,120,214,0)", backgroundColor: "rgba(42,120,214,.10)", pointRadius: 0, pointHoverRadius: 0, fill: "-1", tension: 0.3, order: 1 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: false, interaction: { mode: "nearest", axis: "x", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltipOpts(), filter: (it) => it.datasetIndex < 2, callbacks: {
            title: (it) => (it.length ? new Date(it[0].parsed.x * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : ""),
            label: (c) => c.datasetIndex === 0 ? `${fmt(c.parsed.y)} plays` : `≈ ${fmt(c.parsed.y)} plays expected (likely ${compact(c.raw.lo)}–${compact(c.raw.hi)})` } },
        },
        scales: {
          x: { type: "linear", min: Math.min(...xs) - 43200, max: Math.max(...xs) + 43200, grid: { display: false }, border: { color: COLOR.grid },
               ticks: { stepSize: 86400, maxTicksLimit: 8, callback: (v) => new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }) } },
          y: { beginAtZero: true, max: yMax, grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => compact(v) } },
        },
      },
      plugins: [{ id: "todayLine", afterDatasetsDraw(chart) {
        const { ctx, chartArea: a, scales: { x } } = chart;
        const px = x.getPixelForValue(endTs);
        ctx.save(); ctx.strokeStyle = "#9ca3af"; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = "#6b7280"; ctx.font = "11px " + Chart.defaults.font.family; ctx.fillText("now", px + 5, a.top + 10); ctx.restore();
      } }],
    });
  }

  function outlookCard(g) {
    const f = g.forecast;
    if (!f) return `<div class="card"><div class="card-head"><h2>Outlook</h2></div><div class="empty">A forecast appears after about a day of history for this game.</div></div>`;
    if (f.verdict === "quiet") return `<div class="card"><div class="card-head"><h2>Outlook</h2>${outlookPill(f)}</div><p class="muted small">Fewer than 30 plays in the last 3 days, too few to call a direction.</p></div>`;
    const md = f.milestone && f.milestone.days;
    const ms = md !== null && md !== undefined ? `Expected to pass <b>${fmt(f.milestone.plays)}</b> plays in about <b>${md < 1 ? Math.max(1, Math.round(md * 24)) + " hours" : md.toFixed(1).replace(/\.0$/, "") + " days"}</b>.` : "";
    return `<div class="card">
      <div class="card-head"><h2>Outlook</h2><span>${outlookPill(f)} ${confMeter(f.confidence)}<span class="small muted">${confWord(f.confidence)} confidence</span></span></div>
      <p class="small">Next 3 days: <b>${pct(f.change)}</b> plays per day vs the last 3 days (likely ${pct(f.change_lo)} to ${pct(f.change_hi)}). Next 7 days: <b>≈ ${fmt(f.next7)}</b> plays${usd(f.next7) ? " ≈ <b>" + usd(f.next7) + "</b>" : ""} (likely ${compact(f.next7_lo)}–${compact(f.next7_hi)}). ${ms}</p>
      <div class="chart-box" style="height:200px;margin-top:10px"><canvas id="chGameOutlook"></canvas></div>
      ${f.drivers.length ? `<div class="muted small" style="margin-top:10px">What drives it</div><div class="drivers">${f.drivers.map((d) => `<div class="drv"><span>${esc(d.text)}</span><b class="${d.effect > 0 ? "up" : "down"}">${pct(d.effect)}</b></div>`).join("")}</div>` : ""}
    </div>`;
  }

  async function loadOutlook() {
    const o = await api("/api/outlook");
    state.me = o.username;
    const m = o.model, S = o.mine_summary || {};
    if (!m) {
      $("#olHero").innerHTML = `<div class="empty" style="grid-column:1/-1">The outlook model trains after the next collection cycle. It needs at least 5 days of history.</div>`;
      return;
    }
    const V = S.verdict ? OL[S.verdict] : null;
    const word = { growing: "Your games are growing", steady: "Your games are holding steady", losing: "Your games are losing players" }[S.verdict] || "Not enough data yet";
    const c = S.counts || {};
    $("#olHero").innerHTML = `
      <div>
        <div class="muted small">Next 7 days, all your games</div>
        <div class="big ${V ? V[1] : ""}">${word}</div>
        <div class="ol-counts">
          ${c.growing ? `<span class="ol up">▲ ${c.growing} growing</span>` : ""}${c.steady ? `<span class="ol flat">▶ ${c.steady} steady</span>` : ""}${c.losing ? `<span class="ol down">▼ ${c.losing} losing</span>` : ""}${c.quiet ? `<span class="ol q">${c.quiet} quiet</span>` : ""}
        </div>
      </div>
      <div class="facts">
        <div class="fact"><div class="muted small">Plays expected, next 7 days</div><div class="v">${S.next7 ? "≈ " + compact(S.next7) : "–"}</div>${S.next7 && usd(S.next7) ? `<div class="muted small">≈ ${usd(S.next7)} earned</div>` : ""}<div class="muted small">likely ${compact(S.next7_lo)} – ${compact(S.next7_hi)}</div></div>
        <div class="fact"><div class="muted small">At the current pace</div><div class="v">${S.last7_rate ? compact(S.last7_rate) : "–"}</div><div class="muted small">last 3 days, times 7</div></div>
        <div class="fact"><div class="muted small">Expected change</div><div class="v">${pct(S.change)}</div><div class="muted small">vs the current pace</div></div>
        <div class="fact"><div class="muted small">Typical game right now</div><div class="v">${pct(m.baseline)}</div><div class="muted small">plays per day, next 3 days</div></div>
      </div>`;
    const endTs = o.mine_history.length ? o.mine_history[o.mine_history.length - 1][0] : o.now;
    forecastChart("chOutlook", o.mine_history, S.path, endTs);

    const bt = m.backtest;
    $("#olModelNote").textContent = `updated ${ago(m.forecast_ts)}`;
    const bar = (label, v, cls = "") => `<div class="acc-bar ${cls}"><span>${label}</span><div class="track"><div class="fill" style="width:${Math.round(v * 100)}%"></div></div><span class="r">${Math.round(v * 100)}%</span></div>`;
    const P = bt ? bt.precision : {};
    const pr = (v) => (v ? Math.round(v * 100) + "%" : "–");
    $("#olModel").innerHTML = bt ? `
      <div style="display:flex;gap:14px;align-items:center"><div class="acc-big">${Math.round(bt.accuracy * 100)}%</div>
      <div class="muted small">of outlooks were right when tested on <b>${fmt(bt.games)}</b> games: forecasts made 3 days ago, checked against what really happened.</div></div>
      <div class="acc-bars">
        ${bar("This model", bt.accuracy, "model")}
        ${bar("“The trend continues”", bt.naive_accuracy)}
        ${bar("“Nothing changes”", bt.steady_accuracy)}
      </div>
      <div class="muted small">When it said <span class="ol up">Growing</span> it was right ${pr(P.growing)} of the time, <span class="ol flat">Steady</span> ${pr(P.steady)}, <span class="ol down">Losing</span> ${pr(P.losing)}. The bars <span class="conf c2"><i></i><i></i><i></i></span> next to each game show how often similar predictions were right.</div>
      <p class="muted small" style="margin-top:10px">Learned from ${fmt(m.examples)} moments across ${fmt(m.cuts)} points in time. It compares the last 24 hours with the last 3 days and the last 3 days with the days before, and weighs in the game's age and size and its time on Discover More and Players' Choice. It retrains twice a day and gets more accurate as history grows.</p>`
      : `<p class="muted small">The accuracy test runs once there are at least 8 days of history. Learned from ${fmt(m.examples)} moments so far.</p>`;

    const mine = o.mine.slice().sort((a, b) => (b.outlook.rate_3d || 0) - (a.outlook.rate_3d || 0));
    $("#olMine").innerHTML = mine.length ? `<div class="table-wrap"><table><thead><tr><th>Game</th><th class="r">Plays / day now</th><th>Outlook</th><th class="r">Next 7 days</th><th>Confidence</th><th>Main reason</th></tr></thead><tbody>${
      mine.map((g) => `<tr class="click" data-game="${g.game_id}">
        <td><div class="game-cell">${img(g.thumbnail, "thumb")}<div><div class="t">${esc(g.title)}</div><div class="u">${fmt(g.plays)} plays</div></div></div></td>
        <td class="r num">${fmt(g.outlook.rate_3d)}</td>
        <td>${outlookPill(g.outlook)}</td>
        <td class="r num">${g.outlook.verdict === "quiet" ? "–" : "≈ " + compact(g.outlook.next7) + usdLine(g.outlook.next7)}</td>
        <td>${g.outlook.verdict === "quiet" ? "" : confMeter(g.outlook.confidence) + `<span class="small muted">${confWord(g.outlook.confidence)}</span>`}</td>
        <td class="why">${g.outlook.verdict === "quiet" ? "Too few plays to call" : esc(g.outlook.reason || "")}</td>
      </tr>`).join("")}</tbody></table></div>` : `<div class="empty">No forecasts for your games yet.</div>`;

    const st = o.site, sf = o.site_trend;
    $("#olSite").innerHTML = st ? `
      <div><div class="muted small">All of Astrocade, next 7 days</div>${sf ? `<div class="big ${SITE[sf.verdict][1]}" style="color:var(--${sf.verdict === "growing" ? "good" : sf.verdict === "losing" ? "bad" : "accent-ink"})">${SITE[sf.verdict][2]} ${SITE[sf.verdict][0]}</div><div class="muted small">≈ ${compact(sf.next7)} plays${usdTail(sf.next7)}, ${pct(sf.change)} vs the last 7 days</div>` : ""}</div>
      <div class="ol-counts" style="margin:0">
        <span class="ol up">▲ ${fmt(st.counts.growing)} growing</span><span class="ol flat">▶ ${fmt(st.counts.steady)} steady</span><span class="ol down">▼ ${fmt(st.counts.losing)} losing</span><span class="ol q">${fmt(st.counts.quiet)} quiet</span>
      </div>
      <a class="link small" href="#traffic" style="margin-left:auto">Site traffic →</a>` : "";
    const glist = (rows, val) => compactList(rows.map((x) => ({ ...x, valueHtml: val(x) })), "game", "Nothing here right now.");
    $("#olRising").innerHTML = glist(o.rising, (x) => `${outlookPill(x)}<span class="span">${fmt(x.rate_3d)} / day now</span>`);
    $("#olFalling").innerHTML = glist(o.falling, (x) => `<b class="num" style="color:var(--bad)">−${compact(x.rate_3d * 7 - x.next7)}</b><span class="span">${pct(x.change)} expected</span>`);
    $("#olCreators").innerHTML = compactList(o.creators_rising.map((c) => ({ ...c,
      valueHtml: `<span class="ol ${c.next7 > c.now7 * 1.15 ? "up" : "flat"}">${pct(c.next7 / c.now7 - 1)}</span><span class="span">≈ ${compact(c.next7)} plays${usdTail(c.next7)}, next 7 days</span>` })), "creator", "Nothing here right now.");
  }

  async function loadTraffic() {
    const t = await api("/api/traffic");
    const g = t.growth;
    const word = { growing: ["Astrocade is growing", "up"], shrinking: ["Astrocade is shrinking", "down"], steady: ["Astrocade is holding steady", ""], mixed: ["Mixed signals", ""] }[g.verdict] || ["Not enough history for a verdict yet", ""];
    const F = t.forecast;
    const head = F ? SITE[F.verdict] : null;
    $("#verdict").innerHTML = `<div>${F ? `<div class="muted small">Growing or losing?</div><div class="big ${head[1]}">${head[2]} ${head[0]}</div>
        <div class="fc">${siteSentence(F)} Direction: ${sureWord(F.p_growing)}.</div>
        <div class="muted small" style="margin-top:6px">Other signals: ${word[0].toLowerCase()}${g.score !== null ? ` (weighted change ${g.score > 0 ? "+" : ""}${g.score}%)` : ""}</div>`
      : `<div class="muted small">Overall trend</div><div class="big ${word[1]}">${word[0]}</div>${g.score !== null ? `<div class="muted small">weighted change across ${g.signals.filter((s) => s.change !== null).length} signals: ${g.score > 0 ? "+" : ""}${g.score}%</div>` : ""}`}</div>
      <div class="signals">${g.signals.map((s) => `<span class="sig">${esc(s.name)} ${s.change !== null && s.change !== undefined ? arrow(s.change) : ""}${s.detail ? ` <span class="muted">${esc(s.detail)}</span>` : ""}</span>`).join("")}</div>`;
    $("#siteFcCard").hidden = !F;
    if (F) {
      forecastChart("chSiteFc", F.history, F.path, F.history[F.history.length - 1][0]);
      $("#siteFcNote").textContent = `estimated for the whole site`;
      $("#siteFcHow").innerHTML = `How: plays per day of the same ${fmt(F.creators)} creators (${Math.round(F.share * 100)}% of all plays) over the last ${F.days} complete days, a trend line that ignores single odd days, scaled up to the whole site. The shaded band is the likely range. It does not know about events or updates ahead, so treat it as “where things are heading right now”.`;
    }
    $("#trafficAlerts").innerHTML = t.alerts.map((a) => `<div class="alert ${a.level}"><b>${{ critical: "Problem", warning: "Watch", good: "Good news", info: "Note" }[a.level]}</b><span>${esc(a.text)}</span></div>`).join("");

    const T = t.totals, d = t.discord.info || {}, rk = t.tranco.info || {}, play = t.play.info || {}, ios = t.ios.info || {};
    const tr = t.tranco.series;
    const rank7 = tr.length > 7 ? tr[tr.length - 8][1] : null;
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    $("#trafficKpis").innerHTML = [
      kpi("Total plays", compact(T.plays), `${fmt(T.creators)} creators · ${fmt(T.games)} games`),
      ...(usd(T.plays) ? [kpi("Paid to creators (est.)", usd(T.plays), "all-time, if every play paid your rate")] : []),
      kpi(T.gain_window_complete ? "Plays, last 24 hours" : `Plays, last ${spanLabel(T.gain_window_hours)}`, compact(T.gain), `${fmt(T.gain_creators)} creators measured`),
      kpi("Plays per hour", T.per_hour ? compact(T.per_hour) : "–", "average over that span" + (T.per_hour ? usdTail(T.per_hour) + " an hour" : "")),
      kpi("Global site rank", rk.rank ? "#" + fmt(rk.rank) : "–", rank7 ? `${rank7 > rk.rank ? "up" : "down"} from #${fmt(rank7)} a week ago` : "Tranco list"),
      kpi("Discord", d.members ? compact(d.members) : "–", d.online ? `${fmt(d.online)} online now` : ""),
      kpi("Google Play", play.installs || "–", play.rating ? `★ ${play.rating.toFixed(2)} · ${fmt(play.ratings)} ratings` : ""),
      kpi("App Store", ios.rating ? "★ " + ios.rating.toFixed(2) : "–", ios.ratings ? `${fmt(ios.ratings)} ratings · v${esc(ios.version)}` : ""),
      kpi("New games, last 7 days", fmt(t.new_games.slice(-7).reduce((a, r) => a + r[1], 0)), `${fmt(t.new_creators.slice(-7).reduce((a, r) => a + r[1], 0))} new creators`),
    ].join("");

    const daily = t.daily.filter((x) => x.creators > 0);
    tChart("chDaily", "bar", [{ label: "Plays", data: daily.map((x) => ({ x: x.start_ts + 43200, y: x.plays })),
      colors: daily.map((x) => (x.coverage >= 0.8 ? COLOR.accent : "rgba(42,120,214,.35)")) }],
      { days: true, tipFmt: (c) => `${fmt(c.parsed.y)} plays · ${fmt(daily[c.dataIndex].creators)} creators measured${daily[c.dataIndex].coverage < 0.8 ? " (incomplete)" : ""}` });
    $("#dailyNote").textContent = "lighter bars: not every creator measured yet";
    const panel = t.daily.filter((x) => x.panel_plays !== null && x.panel_plays !== undefined);
    $("#panelNote").textContent = panel.length ? `the same ${fmt(panel[0].panel_creators)} creators every day` : "";
    tChart("chPanel", "line", [{ label: "Plays", data: panel.map((x) => ({ x: x.start_ts + 43200, y: x.panel_plays })) }], { days: true });
    tChart("chRank", "line", [{ label: "Rank", data: tr.map((p) => ({ x: p[0], y: p[1] })) }], { reverse: true, days: true, yFmt: (v) => "#" + fmt(v), tipFmt: (c) => `Rank #${fmt(c.parsed.y)}` });
    $("#discordNote").textContent = d.members ? `${fmt(d.members)} members` : "";
    tChart("chOnline", "line", [{ label: "Online", data: t.discord.online.map((p) => ({ x: p[0], y: p[1] })) }], { tipFmt: (c) => `${fmt(c.parsed.y)} online` });
    tChart("chNewGames", "bar", [{ label: "New games", data: t.new_games.map((r) => ({ x: dayTs(r[0]) + 43200, y: r[1] })) }], { days: true, yFmt: fmt });
    tChart("chNewCreators", "bar", [{ label: "New creators", data: t.new_creators.map((r) => ({ x: dayTs(r[0]) + 43200, y: r[1] })) }], { days: true, yFmt: fmt });

    const H = t.health;
    $("#healthTable").innerHTML = H.length ? `<div class="table-wrap"><table><thead><tr><th>Service</th><th>Now</th><th class="r">Uptime 24h</th><th class="r">Uptime 7 days</th><th class="r">Typical response</th><th class="r">Slow (95th %)</th><th class="r">Last check</th></tr></thead><tbody>${
      H.map((h) => `<tr><td><b>${esc(h.target)}</b></td><td><span class="status-dot ${h.ok ? "ok" : "bad"}"></span>${h.ok ? "Up" : esc(h.error || "Down")}</td><td class="r num">${h.uptime_24h === null ? "–" : h.uptime_24h + "%"}</td><td class="r num">${h.uptime_7d}%</td><td class="r num">${h.median_ms_24h ? fmt(h.median_ms_24h) + " ms" : "–"}</td><td class="r num">${h.p95_ms_24h ? fmt(h.p95_ms_24h) + " ms" : "–"}</td><td class="r muted">${ago(h.ts)}</td></tr>`).join("")
    }</tbody></table></div>` : `<div class="empty">The first check runs with the next collection cycle.</div>`;
    const lat = H.filter((h) => ["Website", "Game page", "Data API"].includes(h.target));
    tChart("chLatency", "line", lat.map((h) => ({ label: h.target, data: h.series.filter((p) => p[1] !== null).map((p) => ({ x: p[0], y: p[1] })) })),
      { legend: true, yFmt: (v) => fmt(v) + " ms", tipFmt: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)} ms` });
    const inc = H.flatMap((h) => h.incidents.map((i) => ({ ...i, target: h.target }))).sort((a, b) => b.start - a.start);
    $("#incidents").innerHTML = inc.length ? `<h2 style="margin:14px 0 6px;font-size:14px">Outages, last 7 days</h2>${inc.slice(0, 8).map((i) => `<div class="alert ${i.ongoing ? "critical" : "info"}"><b>${esc(i.target)}</b><span>${timeStr(i.start)}${i.end > i.start ? " – " + hourStr(i.end) : ""} · ${i.checks} failed check${i.checks > 1 ? "s" : ""} · ${esc(i.error)}${i.ongoing ? " · still failing" : ""}</span></div>`).join("")}`
      : `<p class="muted small" style="margin-top:10px">No outages seen in the last 7 days.</p>`;

    const peers = (ios.peers || []).map((p) => `<tr><td>${esc(p.name)}</td><td class="r num">★ ${p.rating ? p.rating.toFixed(2) : "–"}</td><td class="r num">${fmt(p.ratings)}</td></tr>`).join("");
    $("#appsBox").innerHTML = `
      <div class="app-row"><span class="ic">▶</span><div class="main"><b>Google Play</b><div class="muted small">${esc(play.version ? "v" + play.version : "")}${play.updated ? " · updated " + esc(play.updated) : ""}</div></div><div class="v"><b>${esc(play.installs || "–")}</b> installs<div class="muted small">★ ${play.rating ? play.rating.toFixed(2) : "–"} · ${fmt(play.ratings)} ratings</div></div></div>
      <div class="app-row"><span class="ic">📱</span><div class="main"><b>App Store</b><div class="muted small">${ios.version ? "v" + esc(ios.version) : ""}${ios.released ? " · released " + dateStr(Date.parse(ios.released) / 1000) : ""}</div></div><div class="v"><b>★ ${ios.rating ? ios.rating.toFixed(2) : "–"}</b><div class="muted small">${fmt(ios.ratings)} ratings (US)</div></div></div>
      <div class="app-row"><span class="ic">💬</span><div class="main"><b>Discord</b><div class="muted small">${esc(d.name || "Astrocade")}</div></div><div class="v"><b>${fmt(d.members)}</b> members<div class="muted small">${fmt(d.online)} online now</div></div></div>
      ${peers ? `<p class="muted small" style="margin:12px 0 4px">Similar "make games" apps on the App Store (US):</p><table><tbody>${peers}</tbody></table>` : ""}`;
    $("#newsBox").innerHTML = t.news.length ? t.news.slice(0, 12).map((n) => `<div class="news-item"><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a><div class="muted small">${esc(n.outlet || n.source)}${n.published ? " · " + dateStr(n.published) : ""}</div></div>`).join("") : `<div class="empty">No articles found yet.</div>`;
    $("#trafficSources").innerHTML = `<b>Where these numbers come from.</b> Plays: every creator's total plays from Astrocade, sampled every few hours and interpolated to midnight; "same creators" uses only creators measured on every one of those days, so it is not inflated while the tracker discovers more creators. Global rank: the Tranco research list (combines several traffic rankings; updated daily). Apps: Google Play and the App Store's public listings. Discord: the public invite's member and online counts. Health: requests from this computer every cycle. News: Google News and Hacker News. Astrocade does not publish visitor counts; these are the closest public signals. Similarweb, Cloudflare Radar and Reddit block automated access, so they are not included.`;
  }

  // ---------- collector
  async function loadCollector() {
    const s = await api("/api/status");
    renderStatus(s);
    const c = s.collector;
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    $("#collectorKpis").innerHTML = [
      kpi("Status", c.running ? "Collecting" : "Waiting", c.running ? `${esc(c.phase)} ${c.total ? `${c.progress}/${c.total}` : ""}` : c.next_cycle ? `next run ${until(c.next_cycle)}` : ""),
      kpi("Last run", ago(c.last_cycle), c.last_error ? `<span style="color:var(--bad)">${esc(c.last_error)}</span>` : "no errors"),
      kpi("Games in catalogue", fmt(s.sitemap_games), `sitemap read ${ago(s.sitemap_ts)}`),
      kpi("Not read yet", fmt(s.never_fetched), s.never_fetched ? "first full pass still running" : "full catalogue covered"),
      kpi("Database size", (s.db_bytes / 1048576).toFixed(1) + " MB", `${fmt(s.gone)} removed games`),
    ].join("");
    const rows = s.runs.map((r) => `<tr><td>${timeStr(r.started)}</td><td class="r num">${r.finished ? Math.max(1, r.finished - r.started) + " s" : "running"}</td><td class="r num">${fmt(r.ok)}</td><td class="r num">${fmt(r.failed)}</td><td class="r num">${fmt(r.new_games)}</td><td class="muted small">${esc(r.note || "")}</td></tr>`).join("");
    $("#runsTable").innerHTML = rows ? `<div class="table-wrap"><table><thead><tr><th>Started</th><th class="r">Duration</th><th class="r">Pages read</th><th class="r">Failed</th><th class="r">New games</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty">No runs yet.</div>`;
  }

  function renderStatus(s) {
    const c = s.collector || {};
    const dot = $("#statusDot");
    dot.className = "dot" + (c.running ? " busy" : c.last_error ? " err" : "");
    $("#statusText").textContent = c.running
      ? `Collecting… ${c.total ? Math.round((100 * c.progress) / c.total) + "%" : ""}`
      : `Updated ${ago(c.last_cycle)}${c.next_cycle ? " · next " + until(c.next_cycle) : ""}`;
    $("#refreshBtn").disabled = !!c.running;
  }

  // ---------- detail drawer
  // ---------- extras: remixes, comments, followers, how your game was made, search suggestions
  const briefGame = (b) => (b && b.title ? `<a class="link" href="#" data-game="${b.game_id}">${esc(b.title)}</a> <span class="muted">by @${esc(b.username)}${b.plays ? " · " + compact(b.plays) + " plays" : ""}</span>` : b ? `<span class="muted">a game the tracker has not read yet</span>` : "");

  function remixCard(g) {
    const r = g.remix || {}, x = g.extra || {};
    if (!g.is_remix && !g.remix_count && !r.known_remixes_count && !x.disable_remix) return "";
    const rows = (r.known_remixes || []).map((m) => `<div class="item" data-game="${m.game_id}">${img(m.thumbnail, "thumb")}<div class="main"><div class="t">${esc(m.title)}</div><div class="u">@${esc(m.username)}</div></div><div class="val num">${compact(m.plays)}<span class="span">plays</span></div></div>`).join("");
    return `<div class="card"><div class="card-head"><h2>Remixes</h2><span class="muted small">${x.disable_remix || x.remix_locked ? "remixing is turned off" : "remixing allowed"}</span></div>
      ${g.is_remix && (r.base || r.root) ? `<p class="small">Remix of ${briefGame(r.base)}${r.root ? `<br>Original game: ${briefGame(r.root)}` : ""}</p>` : ""}
      <p class="small" style="margin-top:6px"><b>${fmt(g.remix_count)}</b> remixes on Astrocade${r.known_remixes_count ? ` · the tracker knows ${fmt(r.known_remixes_count)} of them with ${compact(r.known_remixes_plays)} plays together` : ""}</p>
      ${rows ? `<div class="list" style="margin-top:8px">${rows}</div>` : ""}</div>`;
  }

  function commentHtml(c) {
    const when = c.timestamp ? ago(Math.round(c.timestamp / 1000)) : "";
    const atts = (c.attachments || []).map((a) => (a.url || a.thumbnailUrl ? `<img class="cm-att" src="${esc(a.thumbnailUrl || a.url)}" alt="" loading="lazy">` : "")).join("");
    return `<div class="cm" data-cid="${esc(c.id)}">${img(c.profilePicture, "avatar sm")}<div class="cm-main">
      <div class="cm-head"><a class="link" href="#" data-creator="${esc(c.username)}">@${esc(c.username)}</a><span class="muted small">${when}</span></div>
      <div class="cm-text">${esc(c.text || "")}</div>${atts}
      <div class="cm-meta muted small">♥ ${fmt(c.likeCount || 0)}${c.replyCount ? ` · <a class="link" href="#" data-replies="${esc(c.id)}">${c.replyCount} repl${c.replyCount === 1 ? "y" : "ies"}</a>` : ""}</div>
      <div class="cm-replies"></div></div></div>`;
  }

  async function loadComments(gid, sort) {
    const box = $("#cmBox");
    if (!box) return;
    box.innerHTML = `<div class="muted small">Loading comments…</div>`;
    document.querySelectorAll("#cmSort button").forEach((b) => b.classList.toggle("on", b.dataset.sort === sort));
    try {
      const j = await api(`/api/game/${gid}/comments?sort=${sort}`);
      box.innerHTML = j.comments.length ? j.comments.map(commentHtml).join("") : `<div class="empty">No comments yet.</div>`;
      $("#cmTotal").textContent = j.total !== undefined && j.total !== null ? `${fmt(j.total)} comments` : "";
    } catch (e) { box.innerHTML = `<div class="muted small">Could not load comments.</div>`; }
  }

  function commentsCard(g) {
    if (!g.comments) return "";
    return `<div class="card"><div class="card-head"><h2>Comments</h2><span class="seg" id="cmSort"><button data-sort="top" class="on">Top</button><button data-sort="newest">Newest</button></span></div>
      <div class="muted small" id="cmTotal" style="margin:-4px 0 8px"></div><div id="cmBox"></div></div>`;
  }

  // Code & versions + how it was made (any game)
  function creationCard(g) {
    return `<div class="card"><div class="card-head"><h2>Code &amp; versions</h2><span class="seg" id="crTabs"><button data-t="code" class="on">Code</button><button data-t="wishes">Wishes</button><button data-t="assets">Assets</button><button data-t="config">Config</button></span></div>
      <div class="vers" id="dVer"></div>
      <div id="crBox" style="margin-top:12px"><div class="muted small">Loading…</div></div></div>`;
  }
  const dcv = { kind: "published", files: [], path: null, raw: "", ver: null };
  const agoAny = (t) => (t ? ago(t > 1e11 ? t / 1000 : t) : "–");
  function dVersions(g) {
    const v = dcv.ver;
    const box = $("#dVer");
    if (!box) return;
    const btn = (label, href, primary) => `<a class="btn sm ${primary ? "primary" : ""}" href="${href}" target="_blank" rel="noopener">${label}</a>`;
    const pub = `<div class="ver"><div class="ver-h"><span class="vdot pub"></span><b>Published version</b><span class="muted small">${dateStr(g.last_published || g.first_published || g.created_at)}</span></div>
      <div class="ver-b">${btn("▶ Play locally", `/play/${g.game_id}/?v=published`, true)}${btn("⬇ Files (.zip)", `/api/game/${g.game_id}/download.zip?v=published`)}<button class="btn sm" data-dcode="published">View code</button></div></div>`;
    let dr;
    if (!v) dr = `<div class="ver"><div class="ver-h"><span class="vdot"></span><b>Newest draft</b><span class="muted small">checking…</span></div></div>`;
    else if (v.error) dr = `<div class="ver"><div class="ver-h"><span class="vdot"></span><b>Newest draft</b><span class="muted small">${esc(v.error)}</span></div><div class="ver-b"><button class="btn sm" data-drecheck>Check again</button></div></div>`;
    else if (!v.has_draft) dr = `<div class="ver"><div class="ver-h"><span class="vdot pub"></span><b>No unpublished changes</b></div><div class="ver-b"><span class="muted small">The published version is the newest.</span><button class="btn sm" data-drecheck>Check again</button></div></div>`;
    else if (!v.is_mine) dr = `<div class="ver"><div class="ver-h"><span class="vdot draft"></span><b>Unpublished changes exist</b><span class="muted small">not published yet</span></div><div class="ver-b"><span class="muted small">Drafts are private: only @${esc(g.username)} can open them.</span><button class="btn sm" data-drecheck>Check again</button></div></div>`;
    else {
      const have = v.local && v.local_is_current;
      dr = `<div class="ver draft-card"><div class="ver-h"><span class="vdot draft"></span><b>Newest draft</b><span class="muted small">${have ? "on this PC" : v.local ? "newer than the copy on this PC" : "not published yet"}</span></div>
        <div class="ver-b">${have ? btn("▶ Play draft locally", `/play/${g.game_id}/?v=draft`, true) + btn("⬇ Draft (.zip)", `/api/game/${g.game_id}/download.zip?v=draft`) + `<button class="btn sm" data-dcode="draft">View draft code</button>` : ""}
          ${btn("Preview on Astrocade ↗", esc(v.draft_play_url), !have)}${have ? "" : `<button class="btn sm" data-dask>Copy request for Claude</button>`}<button class="btn sm" data-drecheck>Check again</button></div>
        ${have ? "" : `<div class="muted small" style="margin-top:6px">Reading, playing locally or downloading the draft needs your Astrocade login, which the tracker doesn't store: paste the copied request to Claude. "Preview on Astrocade" plays it right away (signed in).</div>`}</div>`;
    }
    box.innerHTML = pub + dr;
  }
  async function dLoadVersions(g) {
    dcv.ver = null;
    dVersions(g);
    try { dcv.ver = await api(`/api/game/${g.game_id}/versions`); } catch (e) { dcv.ver = { error: e.message }; }
    if (drawerGame === g) dVersions(g);
  }
  async function dOpenCode(g, kind, path) {
    dcv.kind = kind;
    document.querySelectorAll("#crTabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === "code"));
    const box = $("#crBox");
    if (!box) return;
    const draftOk = dcv.ver && dcv.ver.local && dcv.ver.local_is_current;
    box.innerHTML = `<div class="dcv-head">${draftOk ? `<span class="seg"><button data-dkind="published" class="${kind === "published" ? "on" : ""}">Published</button><button data-dkind="draft" class="${kind === "draft" ? "on" : ""}">Draft</button></span>` : ""}
        <select id="dcvFile"></select><input id="dcvFind" placeholder="Find…"></div>
      <div class="muted small" id="dcvInfo" style="margin:6px 0"></div><pre class="code dcv-code" id="dcvText">Loading…</pre>`;
    try {
      const j = await api(`/api/game/${g.game_id}/code?v=${kind}`);
      dcv.files = j.files;
      const main = j.files.find((f) => f.path === "game.js") || j.files.find((f) => /index\.html$|game_code\.html$/.test(f.path)) || j.files[0];
      dcv.path = path && j.files.some((f) => f.path === path) ? path : main && main.path;
      $("#dcvFile").innerHTML = j.files.map((f) => `<option value="${esc(f.path)}" ${f.path === dcv.path ? "selected" : ""}>${esc(f.path)} (${(f.size / 1024).toFixed(1)} KB)</option>`).join("");
      $("#dcvFile").onchange = () => dShowFile(g, $("#dcvFile").value);
      $("#dcvFind").oninput = () => dPaint($("#dcvFind").value);
      if (dcv.path) dShowFile(g, dcv.path);
    } catch (e) { const t = $("#dcvText"); if (t) t.textContent = e.message; }
  }
  async function dShowFile(g, path) {
    dcv.path = path;
    $("#dcvText").textContent = "Loading…";
    try {
      let t = (await api(`/api/game/${g.game_id}/code?v=${dcv.kind}&path=${encodeURIComponent(path)}`)).content || "";
      if (/\.json$/.test(path)) { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch (e) { /* keep */ } }
      dcv.raw = t;
      dPaint($("#dcvFind").value);
      $("#dcvText").scrollTop = 0;
    } catch (e) { $("#dcvText").textContent = e.message; }
  }
  function dPaint(q) {
    const lines = dcv.raw.split("\n"), pre = $("#dcvText");
    const num = (i) => `<span class="ln">${i + 1}</span>`;
    if (q && q.length >= 2) {
      const re = new RegExp(esc(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      let hits = 0;
      pre.innerHTML = lines.map((l, i) => { const e = esc(l); if (!re.test(e)) return num(i) + e; re.lastIndex = 0; hits++; return num(i) + e.replace(re, (m) => `<mark>${m}</mark>`); }).join("\n");
      $("#dcvInfo").textContent = `${fmt(lines.length)} lines · ${hits} matching`;
      pre.querySelector("mark")?.scrollIntoView({ block: "center" });
    } else {
      pre.innerHTML = lines.map((l, i) => num(i) + esc(l)).join("\n");
      $("#dcvInfo").textContent = `${fmt(lines.length)} lines`;
    }
  }
  let creation = null;
  function renderCreation(tab) {
    const box = $("#crBox");
    if (!box || !creation) return;
    document.querySelectorAll("#crTabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === tab));
    const c = creation;
    if (tab === "wishes") {
      box.innerHTML = c.wishes.length ? `<div class="wishes">${c.wishes.map((w) => `<div class="wish ${w.role}"><div class="bubble">${esc(w.text)}${w.attachments.map((a) => `<img src="${esc(a.url)}" alt="" loading="lazy">`).join("")}</div><div class="muted small">${w.role === "you" ? "You" : "Astra"}${w.ts ? " · " + timeStr(w.ts) : ""}</div></div>`).join("")}</div>`
        : `<div class="empty">No wishes saved for the published version.</div>`;
    } else if (tab === "assets") {
      box.innerHTML = c.assets.length ? `<div class="assets">${c.assets.map((a) => `<div class="asset">
          ${a.type === "image" ? `<img src="${esc(sized(a.url, 200))}" alt="" loading="lazy">` : a.type === "audio" ? `<audio controls preload="none" src="${esc(a.url)}"></audio>` : `<span class="muted small">${esc(a.type || "file")}</span>`}
          <div class="small"><b>${esc(a.key)}</b>${a.subtype ? ` <span class="pill">${esc(a.subtype)}</span>` : ""}</div>
          <div class="muted small">${esc(a.description || a.prompt || "")}${a.duration ? ` · ${Math.round(a.duration)} s${a.loop ? " loop" : ""}` : ""}</div></div>`).join("")}</div>`
        : `<div class="empty">No generated assets.</div>`;
    } else if (tab === "files") {
      box.innerHTML = `<div class="files">${c.files.map((f) => `<a href="#" class="file" data-path="${esc(f.path)}"><span>${esc(f.path)}</span><span class="muted small">${(f.size / 1024).toFixed(1)} KB</span></a>`).join("")}</div><pre class="code" id="crCode" hidden></pre>`;
    } else {
      let cfg = c.config;
      try { cfg = JSON.stringify(JSON.parse(cfg), null, 2); } catch (e) { /* keep as text */ }
      box.innerHTML = `${cfg ? `<pre class="code">${esc(cfg)}</pre>` : `<div class="empty">No config.</div>`}
        ${c.metadata && c.metadata.art_style ? `<p class="small" style="margin-top:8px"><span class="muted">Art style:</span> ${esc(c.metadata.art_style)}</p>` : ""}
        ${c.design_document ? `<p class="muted small" style="margin-top:8px">Design document</p><pre class="code">${esc(c.design_document)}</pre>` : ""}`;
    }
  }
  async function loadCreation(gid) {
    creation = null;
    try {
      creation = await api(`/api/game/${gid}/creation`);
      const on = document.querySelector("#crTabs button.on");
      if (on && on.dataset.t !== "code") renderCreation(on.dataset.t);
    } catch (e) { const box = $("#crBox"); if (box) box.innerHTML = `<div class="muted small">${esc(e.message)}</div>`; }
  }

  let drawerGame = null, drawerCreator = null;
  function wireGameExtras(g) {
    drawerGame = g;
    drawerCreator = null;
    if (g.comments) loadComments(g.game_id, "top");
    loadCreation(g.game_id);
    dcv.kind = "published"; dcv.path = null;
    dOpenCode(g, "published");
    dLoadVersions(g);
  }
  // one listener for all drawer extras (comment sort, replies, creation tabs, files, follower lists)
  document.addEventListener("click", async (e) => {
    const g = drawerGame;
    const f8 = e.target.closest("[data-follows]");
    if (f8 && drawerCreator) { e.preventDefault(); return loadFollows(drawerCreator, f8.dataset.follows); }
    if (!g) return;
    const s = e.target.closest("#cmSort button");
    if (s) { e.preventDefault(); return loadComments(g.game_id, s.dataset.sort); }
    const t = e.target.closest("#crTabs button");
    if (t) { e.preventDefault(); return t.dataset.t === "code" ? dOpenCode(g, dcv.kind, dcv.path) : (creation ? renderCreation(t.dataset.t) : null); }
    const dc = e.target.closest("[data-dcode]");
    if (dc) { e.preventDefault(); return dOpenCode(g, dc.dataset.dcode); }
    const dk = e.target.closest("[data-dkind]");
    if (dk) { e.preventDefault(); return dOpenCode(g, dk.dataset.dkind, dcv.path); }
    if (e.target.closest("[data-drecheck]")) { e.preventDefault(); return dLoadVersions(g); }
    if (e.target.closest("[data-dask]")) {
      e.preventDefault();
      const text = `Fetch my newest draft of "${g.title}" (${g.game_id}) into the tracker.`;
      try { await navigator.clipboard.writeText(text); e.target.closest("[data-dask]").textContent = "Copied ✓"; } catch (err) { alert(text); }
      return;
    }
    const f = e.target.closest("#crBox .file");
    if (f) {
      e.preventDefault();
      const pre = $("#crCode");
      pre.hidden = false;
      pre.textContent = "Loading…";
      document.querySelectorAll("#crBox .file").forEach((x) => x.classList.toggle("on", x === f));
      try { pre.textContent = (await api(`/api/game/${g.game_id}/creation/file?path=${encodeURIComponent(f.dataset.path)}`)).content; } catch (err) { pre.textContent = err.message; }
      return;
    }
    const r = e.target.closest("[data-replies]");
    if (r) {
      e.preventDefault();
      const holder = r.closest(".cm").querySelector(".cm-replies");
      holder.innerHTML = `<div class="muted small">Loading…</div>`;
      try {
        const j = await api(`/api/game/${g.game_id}/comments?parent=${encodeURIComponent(r.dataset.replies)}`);
        holder.innerHTML = j.comments.map(commentHtml).join("");
      } catch (err) { holder.innerHTML = `<div class="muted small">Could not load replies.</div>`; }
    }
  });

  // followers / following / friends of a creator
  function followButtons(c) {
    const b = (kind, n, label) => `<button class="btn sm" data-follows="${kind}">${fmt(n)} ${label}</button>`;
    return `<div class="follow-btns">${b("followers", c.followers, "followers")}${b("following", c.followees, "following")}${c.friends !== null && c.friends !== undefined ? b("friends", c.friends, "friends") : `<button class="btn sm" data-follows="friends">Friends</button>`}</div><div id="followBox"></div>`;
  }
  async function loadFollows(name, kind) {
    const box = $("#followBox");
    box.innerHTML = `<div class="muted small" style="margin-top:8px">Loading… Astrocade can take a few seconds for long lists.</div>`;
    document.querySelectorAll("[data-follows]").forEach((b) => b.classList.toggle("primary", b.dataset.follows === kind));
    try {
      const j = await api(`/api/creator/${encodeURIComponent(name)}/follows/${kind}`);
      box.innerHTML = j.users.length ? `<div class="follow-grid">${j.users.map((u) => `<a href="#" class="fu" data-creator="${esc(u.username)}">${img(u.avatar, "avatar sm")}<span class="t">@${esc(u.username)}</span><span class="muted small">${u.total_plays ? compact(u.total_plays) + " plays" : ""}</span></a>`).join("")}</div>`
        : `<div class="empty">Nobody here.</div>`;
    } catch (e) { box.innerHTML = `<div class="muted small">Could not load the list.</div>`; }
  }

  // Astrocade's own search suggestions under a search box
  function attachSuggest(input, onPick) {
    const wrap = document.createElement("div");
    wrap.className = "suggest";
    wrap.hidden = true;
    input.parentElement.style.position = "relative";
    input.insertAdjacentElement("afterend", wrap);
    let timer = null, seq = 0;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { wrap.hidden = true; return; }
      timer = setTimeout(async () => {
        const my = ++seq;
        try {
          const j = await api(`/api/suggest?q=${encodeURIComponent(q)}`);
          if (my !== seq) return;
          const items = (j.suggestions || []).slice(0, 8);
          wrap.innerHTML = items.length ? `<div class="sg-head muted small">On Astrocade</div>` + items.map((s, i) => `<a href="#" class="sg" data-i="${i}">${s.thumbnail ? `<img src="${esc(sized(s.thumbnail, 80))}" alt="">` : `<span class="ph"></span>`}<span><b>${esc(s.name)}</b><span class="muted small">${s.type === "creator" ? "creator" : esc(s.subtitle || "game")}</span></span></a>`).join("") : "";
          wrap.hidden = !items.length;
          wrap.querySelectorAll(".sg").forEach((a) => a.addEventListener("mousedown", (e) => { e.preventDefault(); wrap.hidden = true; onPick(items[+a.dataset.i]); }));
        } catch (e) { wrap.hidden = true; }
      }, 220);
    });
    input.addEventListener("blur", () => setTimeout(() => (wrap.hidden = true), 150));
  }

  // ================================================================ INSIGHTS
  const INS = [["launches", "Launches"], ["categories", "Category boost"], ["trends", "Trends"], ["gaps", "Gaps"],
    ["timing", "Best time"], ["updates", "Updates"], ["comments", "Comments"], ["audience", "Audience"]];
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const insSub = () => { const s = (location.hash.split("/")[1] || "launches"); return INS.some((x) => x[0] === s) ? s : "launches"; };
  const pctTxt = (v) => (v === null || v === undefined ? "–" : Math.round(v * 100) + "%");
  const box = (title, sub, body, cls = "") => `<div class="card ${cls}"><div class="card-head"><h2>${title}</h2><span class="muted small">${sub || ""}</span></div>${body}</div>`;
  const tbl = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const gameMini = (g) => `<div class="game-cell">${img(g.thumbnail, "thumb")}<div><div class="t">${esc(g.title || "Untitled")}</div>${g.username ? `<div class="u">@${esc(g.username)}</div>` : ""}</div></div>`;
  const effectPill = (v, good = 0.15) => (v === null || v === undefined ? "–" : `<span class="ol ${v > good ? "up" : v < -good ? "down" : "flat"}">${pct(v)}</span>`);

  function simpleBars(id, labels, values, { color = COLOR.accent, yFmt = compact, tip = (v) => fmt(v), highlight = null } = {}) {
    destroy(id);
    const el = document.getElementById(id);
    if (!el) return;
    charts[id] = new Chart(el, {
      type: "bar",
      data: { labels, datasets: [{ data: values, backgroundColor: values.map((_, i) => (highlight && highlight(i) ? color : color + "99")), borderRadius: 4, barPercentage: 0.85, categoryPercentage: 0.9 }] },
      options: { maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { backgroundColor: "#111827", displayColors: false, callbacks: { label: (c) => tip(c.parsed.y, c.dataIndex) } } },
        scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } }, y: { beginAtZero: true, grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: yFmt } } } },
    });
  }

  async function loadInsights() {
    const sub = insSub();
    $("#insNav").innerHTML = INS.map(([k, l]) => `<a href="#insights/${k}" class="${k === sub ? "on" : ""}">${l}</a>`).join("");
    $("#insBody").innerHTML = `<div class="card"><div class="empty">Calculating…</div></div>`;
    const d = await api(`/api/insights/${sub}`);
    if (insSub() !== sub) return;
    ({ launches: insLaunches, categories: insCategories, trends: insTrends, gaps: insGaps, timing: insTiming,
       updates: insUpdates, comments: insComments, audience: insAudience })[sub](d);
  }

  // ---- launches
  function insLaunches(d) {
    const T = d.typical, mine = d.mine;
    const better = (p) => (p === null || p === undefined ? "–" : `better than ${Math.round(p * 100)}%`);
    const rows = mine.map((m, i) => `<tr class="click-launch ${i === 0 ? "sel" : ""}" data-i="${i}">
      <td>${gameMini(m)}</td><td class="muted">${timeStr(m.published)}</td>
      <td class="r num"><b>${m.plays_24h === null ? "–" : fmt(m.plays_24h)}</b>${m.plays_24h === null ? `<div class="span">first ${spanLabel(m.hours_tracked)}</div>` : ""}</td>
      <td>${m.percentile_24h === null || m.percentile_24h === undefined ? "–" : `<span class="ol ${m.percentile_24h >= .75 ? "up" : m.percentile_24h < .4 ? "down" : "flat"}">${better(m.percentile_24h)}</span>`}</td>
      <td class="r num">${m.plays_72h === null ? "–" : fmt(m.plays_72h)}</td>
      <td class="small">${m.peak_hour ? `hour ${m.peak_hour} <span class="muted">(${esc(m.peak_local)})</span>` : "–"}</td>
      <td class="r num">${m.hours_to_1k === null ? "–" : spanLabel(m.hours_to_1k)}</td></tr>`).join("");
    $("#insBody").innerHTML = `
      <div class="kpis">
        ${[["Typical first day", T.median_24h, `median of ${fmt(T.games)} new games`], ["Top 25% get", T.p75_24h, "plays on day one"], ["Top 10% get", T.p90_24h, "plays on day one"], ["Top 1% get", T.p99_24h, "plays on day one"]]
          .map(([l, v, s]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v === null || v === undefined ? "–" : compact(v)}</div><div class="sub">${s}</div></div>`).join("")}
        <div class="kpi"><div class="label">Day one share</div><div class="value">${T.first_day_share ? Math.round(T.first_day_share) + "%" : "–"}</div><div class="sub">of a new game's first 3 days</div></div>
      </div>
      ${box("Your launches", "click a row for its first 72 hours", mine.length ? tbl(`<th>Game</th><th>Released</th><th class="r">First 24 h</th><th>vs other new games</th><th class="r">First 72 h</th><th>Busiest hour</th><th class="r">To 1,000 plays</th>`, rows) : `<div class="empty">None of your games was released while the tracker was running yet. Your next release will show up here hour by hour.</div>`)}
      <div class="grid two">
        ${box(`<span id="lcTitle">First 72 hours</span>`, "plays per hour · line = a typical launch of the same size", `<div class="chart-box"><canvas id="chLaunch"></canvas></div>`)}
        ${box("When your players come in", "share of your launch plays by hour of the day", `<div class="chart-box"><canvas id="chYourHours"></canvas></div>`)}
      </div>
      ${box("A typical launch", `average of ${fmt(T.curve_games)} new games with 72 h of data`, `<div class="chart-box" style="height:200px"><canvas id="chTypical"></canvas></div>
        <p class="muted small" style="margin-top:8px">Only games the tracker saw within 12 hours of release count (it now checks for new games every 2 hours, so this sample grows quickly).</p>`)}`;
    const showLaunch = (i) => {
      const m = mine[i];
      if (!m) return;
      document.querySelectorAll(".click-launch").forEach((r) => r.classList.toggle("sel", +r.dataset.i === i));
      $("#lcTitle").textContent = `First 72 hours: ${m.title}`;
      const tot = m.curve.reduce((s, c) => s + c[1], 0);
      const shareSum = T.curve_share.slice(0, m.curve.length).reduce((s, v) => s + v, 0) || 1;
      destroy("chLaunch");
      charts.chLaunch = new Chart($("#chLaunch"), {
        data: { labels: m.curve.map((c) => c[0]), datasets: [
          { type: "bar", label: "Plays", data: m.curve.map((c) => c[1]), backgroundColor: COLOR.accent, borderRadius: 3, order: 2 },
          { type: "line", label: "Typical", data: m.curve.map((c, k) => (T.curve_share[k] || 0) / shareSum * tot), borderColor: "#eb6834", borderWidth: 2, pointRadius: 0, tension: 0.3, order: 1 },
        ] },
        options: { maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
          plugins: { legend: { display: false }, tooltip: { backgroundColor: "#111827", callbacks: { title: (it) => `Hour ${it[0].label} after release`, label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)}` } } },
          scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } }, y: { beginAtZero: true, grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: compact } } } },
      });
    };
    document.querySelectorAll(".click-launch").forEach((r) => r.addEventListener("click", () => showLaunch(+r.dataset.i)));
    showLaunch(0);
    if (!mine.length) { const c = $("#chLaunch"); c.style.display = "none"; c.parentElement.insertAdjacentHTML("beforeend", `<div class="empty">No launch yet.</div>`); }
    if (d.your_hours.length) simpleBars("chYourHours", d.your_hours.map((_, h) => h + ":00"), d.your_hours, { yFmt: (v) => v + "%", tip: (v) => `${v}% of your launch plays` });
    else { const c = $("#chYourHours"); c.style.display = "none"; c.parentElement.insertAdjacentHTML("beforeend", `<div class="empty">Appears after your first tracked launch.</div>`); }
    simpleBars("chTypical", T.curve_share.map((_, h) => h + 1), T.curve_share, { yFmt: (v) => v + "%", tip: (v, i) => `hour ${i + 1}: ${v}% of the first 3 days` });
  }

  // ---- category boost
  // how sure: reliable = read on 7+ days and 20+ games moved in or out; early = a number, but little behind it
  const boostTrust = (c) => (c.boost === null || c.boost === undefined ? "collecting" : c.enough && c.days_read >= 7 && c.informative >= 20 ? "reliable" : "early");
  const timesTxt = (v) => {
    if (v === null || v === undefined) return "–";
    const x = 1 + v;
    if (x >= 10) return "more than 10×";
    if (x >= 1.15) return `about ${x < 3 ? x.toFixed(1) : Math.round(x)}× the plays`;
    if (x > 0.87) return "no clear change";
    return `about ${Math.round((1 - x) * 100)}% fewer plays`;
  };
  const trustPill = (t) => ({ reliable: `<span class="ol up">Reliable</span>`, early: `<span class="ol flat">Early guess</span>`, collecting: `<span class="ol q">Collecting</span>` })[t];
  function insCategories(d) {
    const cats = Object.entries(d.categories).map(([k, c]) => ({ k, ...c, trust: boostTrust(c) }));
    const reliable = cats.filter((c) => c.trust === "reliable").sort((a, b) => b.boost - a.boost);
    const early = cats.filter((c) => c.trust === "early").sort((a, b) => b.boost - a.boost);
    const names = (l) => l.map((c) => esc(c.label)).join(", ");
    const strong = early.filter((c) => c.boost >= 1.5).slice(0, 4), mid = early.filter((c) => c.boost >= 0.5 && !strong.includes(c)), weak = early.filter((c) => c.boost < 0.5);
    const minDays = early.length ? Math.min(...early.map((c) => c.days_read)) : 0;
    const top3More = cats.filter((c) => c.top3_boost !== null && c.top3_boost !== undefined && c.boost !== null && c.top3_boost > c.boost).length;
    const withTop3 = cats.filter((c) => c.top3_boost !== null && c.top3_boost !== undefined && c.boost !== null).length;
    // your games: the latest day per game and category
    const seen = new Set(), myLatest = [];
    for (const m of d.mine) { const key = m.game_id + "|" + m.category; if (!seen.has(key) && m.share_listed >= 0.05) { seen.add(key); myLatest.push(m); } }
    const dayName = (ts) => new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "long" });
    const myLines = myLatest.slice(0, 6).map((m) => {
      const ch = m.plays_day_before ? m.plays / m.plays_day_before - 1 : null;
      const how = m.share_listed >= 0.8 ? "almost all day" : m.share_listed >= 0.4 ? `${Math.round(m.share_listed * 100)}% of the day` : `only ${Math.round(m.share_listed * 100)}% of the day`;
      const newIn = m.listed_day_before < 0.1 && m.share_listed >= 0.3;
      const note = m.share_listed >= 0.8 && m.listed_day_before >= 0.8 ? "it's there every day, so the boost is already part of its normal plays (expect a dip if it drops out)"
        : newIn && ch !== null ? `it was new in the list, and plays went ${ch >= 0 ? "up" : "down"} ${Math.abs(Math.round(ch * 100))}% that day`
        : m.share_listed < 0.2 ? "too short to tell"
        : ch !== null ? `plays ${ch >= 0 ? "up" : "down"} ${Math.abs(Math.round(ch * 100))}% vs the day before` : "";
      return `<li><b>${esc(m.title)}</b> was in <b>${esc(m.label)}</b> ${how} on ${dayName(m.day)}${note ? ` – ${note}` : ""}.</li>`;
    }).join("");
    const summary = `<div class="card plain">
      <div class="card-head"><h2>In plain English</h2><span class="muted small">updates with every build</span></div>
      <p>The tracker reads every category list about every 30 minutes and compares each game <b>with itself</b>: on days it was listed longer, did it get more plays than the day before? Averaged over thousands of games, that is the boost. <b>+100% means about twice the plays</b> for a full day in the list.</p>
      ${reliable.length ? `<p><b>Reliable now:</b> ${reliable.map((c) => `getting into <b>${esc(c.label)}</b> means ${timesTxt(c.boost)} while you're there`).join("; ")}.</p>` : `<p><b>Nothing is reliable yet.</b> A category needs a week of data and enough games moving in and out of it.</p>`}
      ${early.length ? `<p><b>Early guesses</b> (some have only ${minDays} day${minDays === 1 ? "" : "s"} of data, so the numbers will still change a lot): ${strong.length ? `the biggest boosts are in ${names(strong)}` : ""}${mid.length ? `${strong.length ? "; " : ""}medium in ${names(mid)}` : ""}${weak.length ? `; little or no boost in ${names(weak)}` : ""}.</p>` : ""}
      ${withTop3 && top3More >= withTop3 / 2 ? `<p><b>The top 3 spots are worth much more</b> than just being somewhere in a list, in ${top3More} of ${withTop3} categories.</p>` : ""}
      <p class="muted small">All numbers are a best case: games often get into a list because they're already taking off, so part of the jump would have happened anyway.</p>
      ${myLines ? `<h3 class="plain-h">Your games lately</h3><ul class="plain-list">${myLines}</ul>` : ""}
    </div>`;
    const rows = cats.map((c) => `<tr>
      <td><b>${esc(c.label)}</b></td>
      <td>${trustPill(c.trust)}</td>
      <td>${c.boost === null || c.boost === undefined ? `<span class="muted small">collecting (${c.days_read} days read)</span>` : `${c.trust === "early" && c.boost >= 9 ? `<span class="ol flat">very big</span>` : effectPill(c.boost, 0.05)} <span class="muted small">${timesTxt(c.boost)}${c.trust === "reliable" ? ` · likely ${pct(c.boost_low)} to ${pct(c.boost_high)}` : ""}</span>`}</td>
      <td>${c.top3_boost === null || c.top3_boost === undefined ? "–" : `${c.trust === "early" && c.top3_boost >= 9 ? `<span class="ol flat">very big</span>` : effectPill(c.top3_boost, 0.05)} <span class="muted small">${timesTxt(c.top3_boost)}</span>`}</td>
      <td class="r num">${fmt(c.games)}</td><td class="r num">${fmt(c.informative)}</td><td class="r num">${fmt(c.days_read)}</td></tr>`).join("");
    const my = d.mine.map((m) => {
      const ch = m.plays_day_before ? m.plays / m.plays_day_before - 1 : null;
      return `<tr><td class="muted">${new Date(m.day * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</td><td>${gameMini(m)}</td><td>${esc(m.label)}</td>
        <td class="r">${Math.round(m.share_listed * 100)}% of the day${m.top3 ? ` <span class="muted small">(${Math.round(m.top3 * 100)}% in top 3)</span>` : ""}</td>
        <td class="r num">${fmt(m.plays)}${usdLine(m.plays)}</td><td>${effectPill(ch)} <span class="muted small">day before listed ${Math.round(m.listed_day_before * 100)}%</span></td></tr>`;
    }).join("");
    $("#insBody").innerHTML = summary + `
      ${box("What a category spot is worth", "extra plays for a full day listed, compared with the same game on other days", tbl(`<th>Category</th><th>How sure</th><th>Full day listed</th><th>Full day in the top 3</th><th class="r">Games seen</th><th class="r">Games that moved in or out</th><th class="r">Days read</th>`, rows) +
        `<p class="muted small" style="margin-top:10px"><b>Reliable</b>: read on 7 or more days, with 20 or more games moving in or out of the list. <b>Early guess</b>: there's a number, but only a few games moved in or out, so one game that blew up can make it huge ("very big"). <b>Collecting</b>: not enough yet. Every game is compared with itself: the change in its plays from one day to the next, against the change in how much of the day it was listed.</p>`)}
      ${box("Your games in categories, day by day", "", my ? tbl(`<th>Day</th><th>Game</th><th>Category</th><th class="r">Listed</th><th class="r">Plays that day</th><th>vs day before</th>`, my) : `<div class="empty">None of your games was listed on a fully tracked day yet.</div>`)}`;
  }


  // ---- trends
  function insTrends(d) {
    const rows = d.rising.map((x) => `<tr>
      <td><b>${esc(x.term)}</b></td>
      <td class="r num">${fmt(x.new_7d)} <span class="muted small">${x.new_prev7 ? `(${x.new_prev7} the week before)` : "(new)"}</span></td>
      <td class="r num"><b>${compact(x.median_per_day)}</b></td>
      <td class="r num">${fmt(x.all_games)}</td>
      <td class="r num">${x.searched ? fmt(x.searched) : "–"}</td>
      <td>${x.top ? `<a href="#" data-game="${x.top.game_id}" class="link">${esc(x.top.title)}</a> <span class="muted small">@${esc(x.top.username)} · ${compact(x.top.per_day)}/day</span>` : ""}</td></tr>`).join("");
    const under = d.underserved.map((x) => `<span class="sig"><b>${esc(x.term)}</b> <span class="muted">${compact(x.median_per_day)}/day · only ${x.all_games} games</span></span>`).join("");
    $("#insBody").innerHTML = `
      ${box("Rising right now", "words and phrases in the titles of games released in the last 14 days", tbl(`<th>Title idea</th><th class="r">New games, 7 days</th><th class="r">Plays/day (median new game)</th><th class="r">All games with it</th><th class="r">In search</th><th>Best new game</th>`, rows))}
      ${box("Underserved", "many plays per new game, few games so far", under ? `<div class="verdict" style="padding:0"><div class="signals" style="justify-content:flex-start">${under}</div></div>` : `<div class="empty">Nothing stands out yet.</div>`)}
      ${box("What people see in search", "Astrocade's own search suggestions, read daily", d.search_terms.length ? `<div class="ol-counts">${d.search_terms.map(([t, n]) => `<span class="pill">${esc(t)} · ${n}</span>`).join("")}</div>` : `<div class="empty">Read once a day; appears after the first read.</div>`)}`;
  }

  // ---- gaps
  async function insGaps(d) {
    const t = await api("/api/insights/trends");
    const max = Math.max(...d.categories.map((c) => c.opportunity), 1);
    const rows = d.categories.map((c) => `<tr>
      <td><b>${esc(c.label)}</b></td>
      <td class="r num">${compact(c.median_per_day)}</td>
      <td class="r num">${Math.round(c.new_share * 100)}%</td>
      <td class="r num">${fmt(c.games_7d)} <span class="muted small">for ${c.slots} spots</span></td>
      <td style="min-width:140px"><div class="bar"><i style="width:${Math.round(c.opportunity / max * 100)}%"></i></div></td></tr>`).join("");
    $("#insBody").innerHTML = `
      ${box("Where it is easiest to stand out", "categories, last 7 days", tbl(`<th>Category</th><th class="r">Plays/day of listed games</th><th class="r">New games among them</th><th class="r">Games that rotated through</th><th>Opportunity</th>`, rows) +
        `<p class="muted small" style="margin-top:10px">Opportunity is high when listed games get many plays, new games make it in often and there are fewer games competing for the spots.</p>`)}
      ${box("Title ideas with little competition", "", t.underserved.length ? tbl(`<th>Idea</th><th class="r">Plays/day (median new game)</th><th class="r">Games with it</th><th>Example</th>`,
        t.underserved.map((x) => `<tr><td><b>${esc(x.term)}</b></td><td class="r num">${compact(x.median_per_day)}</td><td class="r num">${x.all_games}</td><td>${x.top ? `<a href="#" class="link" data-game="${x.top.game_id}">${esc(x.top.title)}</a>` : ""}</td></tr>`).join("")) : `<div class="empty">Nothing stands out yet.</div>`)}`;
  }

  // ---- best time
  function insTiming(d) {
    const all = d.grid.flat().filter((c) => c.median !== null && c.n >= 3).map((c) => c.median);
    const hi = Math.max(...all, 1);
    const blocks = ["0–4", "4–8", "8–12", "12–16", "16–20", "20–24"];
    const heat = `<table class="heat"><thead><tr><th></th>${blocks.map((b) => `<th>${b}</th>`).join("")}</tr></thead><tbody>${d.grid.map((row, wd) => `<tr><th>${DAYS[wd]}</th>${row.map((c) => {
      const a = c.median !== null && c.n >= 3 ? Math.max(0.08, c.median / hi) : 0;
      return `<td style="background:rgba(42,120,214,${a.toFixed(2)});color:${a > 0.55 ? "#fff" : "inherit"}" title="${c.n} games">${c.median !== null && c.n >= 3 ? compact(c.median) : `<span class="muted">${c.n ? c.n + "?" : ""}</span>`}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table>`;
    $("#insBody").innerHTML = `
      <div class="kpis">${d.best_hours.map((b, i) => `<div class="kpi"><div class="label">${["Best", "2nd best", "3rd best"][i]} hour to release</div><div class="value">${b.hour}:00</div><div class="sub">${compact(b.median)} plays on day one (median of ${b.n} games)</div></div>`).join("") || `<div class="kpi"><div class="label">Best hour</div><div class="value">–</div><div class="sub">needs more launches</div></div>`}</div>
      <div class="grid two">
        ${box("First-day plays by release time", "median per weekday and hour block (your local time)", heat + `<p class="muted small" style="margin-top:8px">Numbers with a "?" have fewer than 3 games behind them.</p>`)}
        ${box("By hour of release", `${fmt(d.games)} new games`, `<div class="chart-box"><canvas id="chHourRel"></canvas></div>`)}
      </div>
      <p class="muted small">Based on games the tracker saw within 12 hours of release. The more weeks it runs, the more reliable this gets.</p>`;
    simpleBars("chHourRel", d.by_hour.map((h) => h.hour + ":00"), d.by_hour.map((h) => (h.n >= 10 ? h.median : 0)), { tip: (v, i) => `${fmt(v)} median plays on day one · ${d.by_hour[i].n} games`, highlight: (i) => d.best_hours.some((b) => b.hour === i) });
  }

  // ---- updates
  function insUpdates(d) {
    const what = (e) => ({ last_published: "Published an update", title: "New title", thumbnail: "New thumbnail", description: "New description" }[e.field] || e.field) +
      (e.field === "title" && e.old ? `<div class="muted small">${esc(e.old)} → ${esc(e.new)}</div>` : "");
    const rows = d.events.map((e) => `<tr>
      <td class="muted">${timeStr(e.ts)}</td><td>${gameMini(e)}</td><td>${what(e)}</td>
      ${e.status === "waiting" ? `<td colspan="4" class="muted small">Measuring… ${e.hours_after} of 6+ hours after the change</td>` : `
      <td class="r num">${fmt(e.rate_before)}</td><td class="r num">${fmt(e.rate_after)}</td><td class="r num muted">${fmt(e.expected)}</td>
      <td>${effectPill(e.effect)} <span class="small">${esc(e.verdict)}</span></td>`}</tr>`).join("");
    $("#insBody").innerHTML = box("Did your changes help?", "plays per hour before and after, compared with what the game would have done anyway",
      d.events.length ? tbl(`<th>When</th><th>Game</th><th>Change</th><th class="r">Before (2 days)</th><th class="r">After</th><th class="r">Expected anyway</th><th>Effect</th>`, rows) +
        `<p class="muted small" style="margin-top:10px">"Expected anyway" comes from the outlook model: how the game was heading before the change. Effects within ±15% are normal noise.</p>`
      : `<div class="empty">No updates of your games while the tracker was running yet. Publish one and it appears here; title and thumbnail changes too.</div>`);
  }

  // ---- comments
  function insComments(d) {
    if (!d.total) { $("#insBody").innerHTML = box("Comments", "", `<div class="empty">The tracker reads your games' comments once an hour; they appear here after the first read.</div>`); return; }
    const T = d.tags;
    const ex = (k, title) => (d.examples[k] || []).length ? box(title, `${T[k] || 0} comments`, `<div class="cm-list">${d.examples[k].map((c) => `<div class="cm"><div class="cm-main"><div class="cm-head"><b>@${esc(c.username)}</b><span class="muted small">${esc(c.title)} · ${ago(c.created)}</span></div><div class="cm-text">${esc(c.text)}</div><div class="muted small">♥ ${fmt(c.likes || 0)}</div></div></div>`).join("")}</div>`) : "";
    $("#insBody").innerHTML = `
      <div class="kpis">
        <div class="kpi"><div class="label">Comments read</div><div class="value">${fmt(d.total)}</div><div class="sub">on your games</div></div>
        <div class="kpi"><div class="label">Mood</div><div class="value">${d.mood === null ? "–" : (d.mood >= 0 ? "+" : "") + Math.round(d.mood * 100)}</div><div class="sub">${fmt(d.positive)} positive · ${fmt(d.negative)} negative</div></div>
        <div class="kpi"><div class="label">Bug reports</div><div class="value">${fmt(T.bug || 0)}</div><div class="sub">"lag", "broken", "can't…"</div></div>
        <div class="kpi"><div class="label">Requests</div><div class="value">${fmt(T.request || 0)}</div><div class="sub">"add", "please", "update"…</div></div>
        <div class="kpi"><div class="label">Praise</div><div class="value">${fmt(T.praise || 0)}</div><div class="sub">"love", "fun", "best"…</div></div>
        <div class="kpi"><div class="label">"Admin abuse" calls</div><div class="value">${fmt(T.admin || 0)}</div><div class="sub">players asking for admin events</div></div>
      </div>
      ${box("Per game", "", tbl(`<th>Game</th><th class="r">Comments</th><th class="r">Last 7 days</th><th class="r">Mood</th><th class="r">Bugs</th><th class="r">Requests</th>`,
        d.games.map((g) => `<tr class="click" data-game="${g.game_id}"><td>${esc(g.title)}</td><td class="r num">${fmt(g.comments)}</td><td class="r num">${fmt(g.last_7d)}</td><td class="r">${g.mood === null ? "–" : effectPill(g.mood, 0.1)}</td><td class="r num">${fmt(g.tags.bug || 0)}</td><td class="r num">${fmt(g.tags.request || 0)}</td></tr>`).join("")))}
      <div class="grid two">${ex("bug", "Bug reports")}${ex("request", "Requests")}</div>
      <div class="grid two">${ex("praise", "Praise")}${ex("negative", "Complaints")}</div>
      ${box("Most used words", "", `<div class="ol-counts">${d.words.map(([w, n]) => `<span class="pill">${esc(w)} · ${n}</span>`).join("")}</div>`)}`;
  }

  // ---- audience
  function insAudience(d) {
    const rows = d.games.map((g) => `<tr class="click" data-game="${g.game_id}"><td>${esc(g.title)}</td><td class="r num">${fmt(g.plays)}</td>
      <td class="r num">${g.like_rate === null ? "–" : (g.like_rate * 100).toFixed(1)}</td>
      <td>${g.like_percentile === null ? "–" : `<span class="ol ${g.like_percentile >= .7 ? "up" : g.like_percentile < .35 ? "down" : "flat"}">better than ${Math.round(g.like_percentile * 100)}%</span>`}</td>
      <td class="r num">${g.comment_rate === null ? "–" : (g.comment_rate * 1000).toFixed(1)}</td><td class="r num">${g.share_rate === null ? "–" : (g.share_rate * 100).toFixed(1)}</td></tr>`).join("");
    $("#insBody").innerHTML = `
      ${box("Followers over time", d.followers.length ? `${fmt(d.followers[d.followers.length - 1][1])} now` : "", `<div class="chart-box"><canvas id="chFollowers"></canvas></div>`)}
      ${box("How much players like your games", `site median: ${d.site_like_rate ? (d.site_like_rate * 100).toFixed(1) : "–"} likes per 100 plays`,
        tbl(`<th>Game</th><th class="r">Plays</th><th class="r">Likes / 100 plays</th><th>vs all games (1,000+ plays)</th><th class="r">Comments / 1,000 plays</th><th class="r">Shares / 100 plays</th>`, rows))}`;
    if (chartOrEmpty($("#chFollowers").parentElement, d.followers, 2, "Needs a second data point.")) lineChart("chFollowers", d.followers, "Followers");
  }

  // ================================================================ WATCHLIST
  const watched = new Set();
  const watchKey = (kind, key) => `${kind}:${String(key).toLowerCase()}`;
  const watchBtn = (kind, key) => `<button class="btn sm watch-btn ${watched.has(watchKey(kind, key)) ? "on" : ""}" data-watch="${kind}" data-key="${esc(key)}">${watched.has(watchKey(kind, key)) ? "★ Watching" : "☆ Watch"}</button>`;

  async function loadWatchlist() {
    const d = await api("/api/watchlist");
    watched.clear();
    d.watchlist.forEach((w) => watched.add(watchKey(w.kind, w.key)));
    const cs = d.creators.filter((c) => !c.missing);
    const rows = cs.map((c) => `<tr class="click ${c.is_me ? "mine" : ""}" data-creator="${esc(c.username)}">
      <td><div class="game-cell">${img(c.avatar, "avatar sm")}<span class="t">@${esc(c.username)}</span>${c.is_me ? '<span class="badge you">You</span>' : ""}</div></td>
      <td class="r num"><b>${fmt(c.total_plays)}</b></td><td class="r">${gainCell(c.d1)}</td><td class="r">${gainCell(c.d7)}</td>
      <td>${c.outlook && c.outlook.verdict ? outlookPill({ verdict: c.outlook.verdict, change: c.outlook.change }) : "–"}</td>
      <td class="r num">${fmt(c.in_charts)}</td><td class="r num">${fmt(c.followers)}</td><td class="r num">#${fmt(c.rank)}</td><td class="r num">${fmt(c.games)}</td>
      <td>${c.is_me ? "" : `<button class="btn sm" data-unwatch="creator" data-key="${esc(c.username)}" title="Remove">✕</button>`}</td></tr>`).join("");
    $("#wlCreators").innerHTML = cs.length > 1 ? tbl(`<th>Creator</th><th class="r">Total plays</th><th class="r">Last 24h</th><th class="r">Last 7 days</th><th>Outlook</th><th class="r">Games in categories now</th><th class="r">Followers</th><th class="r">Rank</th><th class="r">Games</th><th></th>`, rows)
      : `<div class="empty">Add creators above to compare them with you.</div>`;
    $("#wlChartCard").hidden = cs.length < 2;
    if (cs.length >= 2) {
      destroy("chWatch");
      charts.chWatch = new Chart($("#chWatch"), {
        type: "line",
        data: { datasets: cs.map((c, i) => ({ label: "@" + c.username, data: c.daily.map((p) => ({ x: p[0] - 43200, y: p[1] })), borderColor: c.is_me ? COLOR.accent : ["#eb6834", "#1baf7a", "#8b5cf6", "#e11d48", "#0ea5e9", "#f59e0b", "#64748b"][i % 7], borderWidth: c.is_me ? 3 : 2, pointRadius: 2, tension: 0.25 })) },
        options: { maintainAspectRatio: false, animation: false, interaction: { mode: "nearest", axis: "x", intersect: false },
          plugins: { legend: { display: true, position: "top", align: "end", labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } }, tooltip: { backgroundColor: "#111827", callbacks: { title: (it) => (it.length ? new Date(it[0].parsed.x * 1000).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : ""), label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)}` } } },
          scales: { x: { type: "linear", grid: { display: false }, ticks: { maxTicksLimit: 8, callback: (v) => new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }) } }, y: { beginAtZero: true, grid: { color: COLOR.grid }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: compact } } } },
      });
    }
    $("#wlGames").innerHTML = d.games.length ? gamesTable(d.games, { compactCols: true }) : `<div class="empty">Add games above (paste a link, or use ☆ Watch on any game).</div>`;
  }

  async function toggleWatch(kind, key, on) {
    try {
      const r = await post("/api/watch", { kind, key, on });
      const k = watchKey(kind, r.key);
      if (on) watched.add(k); else watched.delete(k);
      document.querySelectorAll(`.watch-btn[data-watch="${kind}"]`).forEach((b) => {
        if (watchKey(kind, b.dataset.key) === k || watchKey(kind, b.dataset.key) === watchKey(kind, key)) { b.classList.toggle("on", on); b.textContent = on ? "★ Watching" : "☆ Watch"; }
      });
      if (state.tab === "watchlist") loadWatchlist();
      return true;
    } catch (e) { alert(e.message); return false; }
  }

  // ================================================================ ALERTS
  const ALERT_ICON = { category: "🏷️", outlook: "📈", milestone: "🏆", comments: "💬", competitor: "⚔️", watch: "👀", cheater: "🚩", weekly: "🗓️" };
  async function refreshAlertBadge() {
    try {
      const d = await api("/api/alerts");
      $("#alertCount").textContent = d.unseen > 99 ? "99+" : d.unseen;
      $("#alertCount").hidden = !d.unseen;
      watched.clear();
      d.watchlist.forEach((w) => watched.add(watchKey(w.kind, w.key)));
      return d;
    } catch { return null; }
  }
  async function openAlerts() {
    openDrawer(`<div class="empty">Loading…</div>`);
    drawerGame = null; drawerCreator = null;
    const d = await api("/api/alerts");
    const S = d.settings;
    $("#drawerBody").innerHTML = `
      <h1 style="margin-bottom:12px">Alerts</h1>
      <div class="card"><div class="card-head"><h2>Recent</h2><span class="muted small">${d.alerts.length ? "" : "nothing yet"}</span></div>
        ${d.alerts.length ? `<div class="alerts-list">${d.alerts.map((a) => `<div class="al ${a.seen ? "" : "new"}" ${a.game_id ? `data-game="${a.game_id}"` : a.username ? `data-creator="${esc(a.username)}"` : ""}>
          <span class="ic">${ALERT_ICON[a.kind] || "🔔"}</span><div class="main"><b>${esc(a.title)}</b><div class="muted small">${esc(a.body)}</div></div><span class="muted small">${ago(a.ts)}</span></div>`).join("")}</div>`
          : `<div class="empty">Alerts appear here (and as notifications) when something happens with your games.</div>`}</div>
      <div class="card"><div class="card-head"><h2>Notify me when…</h2></div>
        <div class="checks">${Object.entries(d.kinds).map(([k, l]) => `<label><input type="checkbox" data-kind="${k}" ${S.kinds[k] ? "checked" : ""}> ${ALERT_ICON[k] || ""} ${esc(l)}</label>`).join("")}</div></div>
      <div class="card"><div class="card-head"><h2>Where</h2></div>
        <label class="row-check"><input type="checkbox" id="alWin" ${S.windows ? "checked" : ""}> Windows notification on this PC</label>
        <div class="field"><label>Discord webhook <span class="muted small">(Server settings → Integrations → Webhooks → New webhook → Copy URL)</span></label>
          <input id="alHook" placeholder="https://discord.com/api/webhooks/…" value="${esc(S.discord_webhook || "")}"></div>
        <div class="field"><label>Phone push via the free ntfy app <span class="muted small">(install "ntfy", subscribe to this topic)</span></label>
          <div class="row"><input id="alNtfy" placeholder="a secret topic name" value="${esc(S.ntfy_topic || "")}"><button class="btn" id="alGen" type="button">Make one</button></div>
          <div class="muted small">Anyone who knows the topic name can read these alerts, so use a long random one.</div></div>
        <div class="row" style="margin-top:12px"><button class="btn primary" id="alSave">Save</button><button class="btn" id="alTest">Send a test</button><span class="small" id="alMsg"></span></div></div>`;
    $("#alGen").onclick = () => { $("#alNtfy").value = "astrocade-" + crypto.getRandomValues(new Uint32Array(3)).join("").slice(0, 18); };
    const save = async () => {
      const kinds = {};
      document.querySelectorAll("[data-kind]").forEach((c) => (kinds[c.dataset.kind] = c.checked));
      await post("/api/alerts/settings", { windows: $("#alWin").checked, discord_webhook: $("#alHook").value.trim(), ntfy_topic: $("#alNtfy").value.trim(), kinds });
    };
    $("#alSave").onclick = async () => { try { await save(); $("#alMsg").textContent = "Saved."; } catch (e) { $("#alMsg").textContent = e.message; } };
    $("#alTest").onclick = async () => { try { await save(); await post("/api/alerts/test"); $("#alMsg").textContent = "Test sent."; } catch (e) { $("#alMsg").textContent = e.message; } };
    if (d.unseen) { await post("/api/alerts/seen"); refreshAlertBadge(); }
  }

  // ================================================================ CODE & PLAY
  const codeState = { projects: [], sel: null, file: null };
  async function loadCode() {
    const d = await api("/api/projects");
    codeState.projects = d.projects;
    if (!codeState.sel || !d.projects.some((p) => p.game_id === codeState.sel)) codeState.sel = d.projects[0] && d.projects[0].game_id;
    $("#codeList").innerHTML = d.projects.length ? d.projects.map((p) => `
      <a href="#" class="proj ${p.game_id === codeState.sel ? "on" : ""}" data-proj="${p.game_id}">${img(p.thumbnail, "thumb")}
        <div><div class="t">${esc(p.title)}</div><div class="u">${p.unpublished_edits ? "unpublished changes · " : ""}fetched ${p.pulled ? ago(Date.parse(p.pulled) / 1000) : "–"}</div></div></a>`).join("")
      : `<div class="empty">No projects fetched yet.</div>`;
    renderProject();
  }
  function renderProject() {
    const p = codeState.projects.find((x) => x.game_id === codeState.sel);
    if (!p) { $("#codeMain").innerHTML = `<div class="card"><div class="empty">Ask Claude to “fetch my newest game” and it appears here.</div></div>`; return; }
    const main = p.files.find((f) => f.path === "game.js") || p.files.find((f) => /index\.html$|game_code\.html$/.test(f.path)) || p.files[0];
    codeState.file = codeState.file && p.files.some((f) => f.path === codeState.file) ? codeState.file : main && main.path;
    $("#codeMain").innerHTML = `
      <div class="card">
        <div class="card-head"><h2>${esc(p.title)}</h2><span class="muted small">${p.unpublished_edits ? "newest draft (not published yet)" : "newest saved version (same as published)"} · fetched ${p.pulled ? timeStr(Date.parse(p.pulled) / 1000) : "–"}</span></div>
        <div class="row" style="margin-top:0;flex-wrap:wrap">
          <a class="btn primary" href="/play/${p.game_id}/" target="_blank" rel="noopener">▶ Play locally</a>
          ${p.draft_play_url ? `<a class="btn" href="${esc(p.draft_play_url)}" target="_blank" rel="noopener">Play on Astrocade ↗</a>` : ""}
          <a class="btn" href="#" data-game="${p.game_id}">Stats</a>
          <button class="btn" id="codeEmbed">Preview here</button>
        </div>
        <p class="muted small" style="margin-top:8px">“Play locally” runs these exact files on your PC: saves stay in this browser, the leaderboard is local. “Play on Astrocade” opens this version on astrocade.com; it only works for you, signed in.</p>
        <div id="codeFrame"></div>
      </div>
      <div class="card code-card">
        <div class="files-col">${p.files.map((f) => `<a href="#" class="file ${f.path === codeState.file ? "on" : ""}" data-file="${esc(f.path)}"><span>${esc(f.path)}</span><span class="muted small">${(f.size / 1024).toFixed(1)} KB</span></a>`).join("")}</div>
        <div class="code-col"><div class="code-head"><b id="codeName"></b><span class="muted small" id="codeInfo"></span><input id="codeFind" placeholder="Find…"></div><pre class="code big" id="codeText">Loading…</pre></div>
      </div>`;
    $("#codeEmbed").onclick = () => {
      $("#codeFrame").innerHTML = `<div class="play-frame"><iframe src="/play/${p.game_id}/" allow="autoplay; fullscreen; gamepad" title="${esc(p.title)}"></iframe></div>`;
    };
    $("#codeFind").oninput = () => findInCode($("#codeFind").value);
    showFile(p.game_id, codeState.file);
  }
  let codeRaw = "";
  async function showFile(gid, path) {
    if (!path) return;
    codeState.file = path;
    document.querySelectorAll(".files-col .file").forEach((a) => a.classList.toggle("on", a.dataset.file === path));
    $("#codeName").textContent = path;
    $("#codeText").textContent = "Loading…";
    try {
      const j = await api(`/api/projects/${gid}/file?path=${encodeURIComponent(path)}`);
      codeRaw = j.content;
      let text = j.content;
      if (/\.json$/.test(path)) { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* keep */ } }
      codeRaw = text;
      $("#codeInfo").textContent = `${fmt(text.split("\n").length)} lines`;
      findInCode($("#codeFind").value);
    } catch (e) { $("#codeText").textContent = e.message; }
  }
  function findInCode(q) {
    const pre = $("#codeText");
    const lines = codeRaw.split("\n");
    const num = (i) => `<span class="ln">${i + 1}</span>`;
    if (!q || q.length < 2) {
      pre.innerHTML = lines.map((l, i) => num(i) + esc(l)).join("\n");
      return;
    }
    const low = q.toLowerCase();
    let first = null, hits = 0;
    pre.innerHTML = lines.map((l, i) => {
      if (!l.toLowerCase().includes(low)) return num(i) + esc(l);
      hits++;
      if (first === null) first = i;
      return num(i) + esc(l).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])), "gi"), (m) => `<mark>${m}</mark>`);
    }).join("\n");
    $("#codeInfo").textContent = `${hits} matching lines`;
    if (first !== null) pre.querySelector("mark")?.scrollIntoView({ block: "center" });
  }
  document.addEventListener("click", (e) => {
    const pr = e.target.closest("[data-proj]");
    if (pr) { e.preventDefault(); codeState.sel = pr.dataset.proj; codeState.file = null; document.querySelectorAll(".proj").forEach((a) => a.classList.toggle("on", a === pr)); return renderProject(); }
    const f = e.target.closest(".files-col [data-file]");
    if (f) { e.preventDefault(); return showFile(codeState.sel, f.dataset.file); }
  });

  async function openGame(id) {
    openDrawer(`<div class="empty">Loading…</div>`);
    const g = await api(`/api/game/${id}`);
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    const charts = (g.charts || []).map((c) => `${c.category.replace("_", " ")} best #${c.best_rank}`).join(" · ");
    $("#drawerBody").innerHTML = `
      <div class="hero">
        ${g.extra && g.extra.video_preview ? `<video class="cover" src="${esc(g.extra.video_preview)}" poster="${esc(sized(g.thumbnail, 240))}" muted autoplay loop playsinline></video>` : g.thumbnail ? `<img class="cover" src="${esc(sized(g.thumbnail, 240))}" alt="">` : ""}
        <div>
          <h1>${esc(g.title)}${g.is_mine ? '<span class="badge you">You</span>' : ""}${g.is_remix ? '<span class="badge">Remix</span>' : ""}${g.extra && g.extra.is_pinned ? '<span class="badge">Pinned</span>' : ""}${(g.extra && g.extra.card_badges || []).map((b) => `<span class="badge">${esc(typeof b === "string" ? b : b.label || b.type || "")}</span>`).join("")}</h1>
          <div class="muted">by <a class="link" href="#" data-creator="${esc(g.username)}">@${esc(g.username)}</a> · published ${dateStr(g.first_published || g.created_at)}${g.is_remix ? " · remix" : ""}</div>
          <p class="desc">${esc(g.description || "")}</p>
          <p class="small" style="margin-top:8px">${watchBtn("game", g.game_id)} <a class="btn sm" href="/play/${g.game_id}/?v=published" target="_blank" rel="noopener" title="Run the published version on this PC">▶ Play locally</a> <a class="link" href="${gameUrl(g)}" target="_blank" rel="noopener">Open on Astrocade ↗</a>${charts ? ` · <span class="muted">Charted: ${esc(charts)}</span>` : ""}</p>
        </div>
      </div>
      <div class="kpis">
        ${kpi("Plays", fmt(g.plays), `rank #${fmt(g.rank)} on Astrocade`)}
        ${usd(g.plays) ? kpi("Earned (est.)", usd(g.plays), g.d1 > 0 ? `≈ ${usd(g.d1)} in the last 24h` : "all-time") : ""}
        ${kpi("Last hour", g.h1 === null ? "–" : signed(g.h1), (g.h1 > 0 ? usd(g.h1) + " " : "") + winSub(g.windows.h1))}
        ${kpi("Last 24h", g.d1 === null ? "–" : signed(g.d1), (g.d1 > 0 ? usd(g.d1) + " " : "") + winSub(g.windows.d1))}
        ${kpi("Shares", fmt(g.shares))}
        ${kpi("Likes", fmt(g.likes), g.comments !== null ? `${fmt(g.comments)} comments` : "")}
        ${kpi("Remixes", fmt(g.remix_count))}
        ${kpi("Comments", fmt(g.comments))}
      </div>
      ${outlookCard(g)}
      ${creationCard(g)}
      ${remixCard(g)}
      ${commentsCard(g)}
      <div class="card"><div class="card-head"><h2>Plays over time</h2><span class="muted small">${g.series.length} data points</span></div><div class="chart-box"><canvas id="chartGame"></canvas></div></div>
      <div class="card"><div class="card-head"><h2>Plays per hour</h2><span class="muted small">last 48 hours</span></div><div class="chart-box"><canvas id="chartGameHourly"></canvas></div></div>
      <div class="muted small">Tracked since ${dateStr(g.first_seen)} · last data ${ago(g.data_ts)} ·
        <a class="link" href="#" id="trackToggle">${g.tracked ? "Stop live tracking" : "Track live every cycle"}</a></div>`;
    if (g.has_leaderboard) {
      $("#drawerBody").insertAdjacentHTML("beforeend", `<div class="card"><div class="card-head"><h2>Leaderboard</h2><span class="muted small">top 10 players</span></div><div id="lbBox" class="muted small">Loading…</div></div>`);
      api(`/api/leaderboard/${g.game_id}`).then((j) => {
        const box = $("#lbBox");
        if (!box) return;
        box.className = "";
        box.innerHTML = j.entries.length ? `<div class="list">${j.entries.map((e, i) => `<div class="item" style="cursor:default"><span class="pos">${i + 1}</span>${img(e.profilePicture, "avatar sm")}<div class="main"><div class="t">${esc(e.username)}</div></div><div class="val num">${fmt(e.score)}</div></div>`).join("")}</div>` : `<div class="empty">No scores yet.</div>`;
      }).catch(() => { const box = $("#lbBox"); if (box) box.textContent = "Could not load the leaderboard."; });
    }
    if (g.forecast && g.forecast.verdict !== "quiet") forecastChart("chGameOutlook", g.forecast.history, g.forecast.path, g.data_ts);
    if (chartOrEmpty($("#chartGame").parentElement, g.series, 2, g.limited ? "The website only carries this chart for the biggest games." : "Only one data point so far. The game is re-read every few hours, or every cycle if tracked live.")) lineChart("chartGame", g.series, "Plays");
    if (chartOrEmpty($("#chartGameHourly").parentElement, g.hourly, 1, "Hourly bars appear once data spans a full hour.")) barChart("chartGameHourly", g.hourly, "Plays");
    wireGameExtras(g);
    $("#trackToggle").onclick = async (e) => {
      e.preventDefault();
      await post(g.tracked ? "/api/untrack" : "/api/track", { game: g.game_id });
      openGame(g.game_id);
    };
  }

  async function openCreator(name) {
    openDrawer(`<div class="empty">Loading…</div>`);
    let c;
    try { c = await api(`/api/creator/${encodeURIComponent(name)}`); }
    catch (e) {
      try { await api(`/api/report/${encodeURIComponent(name)}`); c = await api(`/api/creator/${encodeURIComponent(name)}`); }
      catch (e2) { $("#drawerBody").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    }
    drawerGame = null;
    drawerCreator = c.username;
    const kpi = (label, value, sub = "") => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
    $("#drawerBody").innerHTML = `
      <div class="hero">
        ${img(c.avatar, "avatar")}
        <div><h1>@${esc(c.username)}${c.username === state.me ? '<span class="badge you">You</span>' : ""}</h1>
        <div class="muted">${c.username === state.me ? "" : watchBtn("creator", c.username) + " "}<a class="link" href="${ASTRO}/profile/${encodeURIComponent(c.username)}" target="_blank" rel="noopener">Profile ↗</a></div>${followButtons(c)}</div>
      </div>
      <div class="kpis">
        ${kpi("Total plays", fmt(c.total_plays), `rank #${fmt(c.rank)} of ${fmt(c.creators_total)}`)}
        ${usd(c.total_plays) ? kpi("Earned (est.)", usd(c.total_plays), c.d7 > 0 ? `≈ ${usd(c.d7)} in the last 7 days` : "all-time") : ""}
        ${kpi("Last hour", c.h1 === null ? "–" : signed(c.h1), (c.h1 > 0 ? usd(c.h1) + " " : "") + winSub(c.windows.h1))}
        ${kpi("Last 24h", c.d1 === null ? "–" : signed(c.d1), (c.d1 > 0 ? usd(c.d1) + " " : "") + winSub(c.windows.d1))}
        ${kpi("Last 7 days", c.d7 === null ? "–" : signed(c.d7), (c.d7 > 0 ? usd(c.d7) + " " : "") + winSub(c.windows.d7))}
        ${c.social ? kpi("Likes", fmt(c.social.likes), `${fmt(c.social.comments)} comments`) : ""}
        ${c.social ? kpi("Remixed", fmt(c.social.remix_count_total), c.social.remixed_by_others ? `${fmt(c.social.remixed_by_others)} known remixes · ${compact(c.social.remixed_by_others_plays)} plays` : "times by others") : ""}
        ${c.social && c.social.own_remixes ? kpi("Own remixes", fmt(c.social.own_remixes), `${compact(c.social.own_remix_plays)} plays`) : ""}
      </div>
      <div class="card"><div class="card-head"><h2>Total plays over time</h2></div><div class="chart-box"><canvas id="chartCreator"></canvas></div></div>
      <div class="card"><div class="card-head"><h2>Games</h2><span class="muted small">${c.limited && c.games_total > c.games.length ? `the ${c.games.length} biggest of ${fmt(c.games_total)}` : `${c.games.length} tracked`}</span></div>${gamesTable(c.games, { showCreator: false, startRank: 1, compactCols: true, windows: c.games_windows })}</div>`;
    if (chartOrEmpty($("#chartCreator").parentElement, c.series, 2, c.limited ? "The website only carries this chart for the 25 biggest creators and the ones on your watchlist." : "Only one data point so far.")) lineChart("chartCreator", c.series, "Total plays");
  }

  function openDrawer(html) {
    $("#drawerBody").innerHTML = html;
    $("#drawer").hidden = false;
    $("#drawerBackdrop").hidden = false;
    $("#drawer").scrollTop = 0;
  }
  function closeDrawer() {
    $("#drawer").hidden = true;
    $("#drawerBackdrop").hidden = true;
    ["chartGame", "chartGameHourly", "chartCreator"].forEach(destroy);
  }

  // ---------- events
  document.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (th) {
      const sel = th.closest(".view")?.querySelector("select");
      if (sel && [...sel.options].some((o) => o.value === th.dataset.sort)) {
        sel.value = th.dataset.sort;
        sel.dispatchEvent(new Event("change"));
      }
      return;
    }
    if (e.target.closest("a[href^='http']")) return;
    const el = e.target.closest("[data-game],[data-creator]");
    if (!el) return;
    e.preventDefault();
    if (el.dataset.creator !== undefined) openCreator(el.dataset.creator);
    else openGame(el.dataset.game);
  });
  $("#drawerClose").onclick = closeDrawer;
  $("#drawerBackdrop").onclick = closeDrawer;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
  window.addEventListener("hashchange", () => { closeDrawer(); route(); });

  const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  $("#gamesSearch").addEventListener("input", debounce(() => { state.gamesOffset = 0; loadGames(); }));
  const pickSuggestion = (s) => (s.type === "creator" ? openCreator(s.name) : openGame(s.id));
  attachSuggest($("#gamesSearch"), pickSuggestion);
  attachSuggest($("#creatorsSearch"), pickSuggestion);
  $("#gamesSort").addEventListener("change", () => { state.gamesOffset = 0; loadGames(); });
  $("#creatorsSearch").addEventListener("input", debounce(() => { state.creatorsOffset = 0; loadCreators(); }));
  $("#creatorsSort").addEventListener("change", () => { state.creatorsOffset = 0; loadCreators(); });
  $("#myGamesSort").addEventListener("change", loadMyGames);

  document.addEventListener("click", (e) => {
    const w = e.target.closest(".watch-btn");
    if (w) { e.preventDefault(); e.stopPropagation(); return toggleWatch(w.dataset.watch, w.dataset.key, !w.classList.contains("on")); }
    const u = e.target.closest("[data-unwatch]");
    if (u) { e.preventDefault(); e.stopPropagation(); return toggleWatch(u.dataset.unwatch, u.dataset.key, false); }
  }, true);
  $("#watchForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kind = (e.submitter && e.submitter.dataset.kind) || "creator";
    const key = $("#watchInput").value.trim();
    $("#watchMsg").textContent = "Adding…";
    if (await toggleWatch(kind, key, true)) { $("#watchMsg").textContent = ""; $("#watchInput").value = ""; } else $("#watchMsg").textContent = "";
  });
  $("#alertBtn").onclick = openAlerts;
  $("#weeklyNow").onclick = async () => {
    const b = $("#weeklyNow");
    b.disabled = true; b.textContent = "Rendering…";
    try { const r = await post("/api/weekly/run"); b.textContent = "Sent ✓"; b.title = r.path; } catch (err) { alert(err.message); b.textContent = "Send weekly report now"; }
    setTimeout(() => { b.disabled = false; b.textContent = "Send weekly report now"; }, 5000);
  };
  refreshAlertBadge();
  setInterval(refreshAlertBadge, 60000);

  $("#quickBtn").onclick = async () => {
    try { await post("/api/overlay"); } catch (err) { alert(err.message); }
  };
  $("#refreshBtn").onclick = async () => {
    $("#refreshBtn").disabled = true;
    await post("/api/refresh");
    setTimeout(pollStatus, 800);
  };
  $("#trackForm").onsubmit = async (e) => {
    e.preventDefault();
    const msg = $("#trackMsg");
    msg.style.color = "var(--muted)";
    msg.textContent = "Loading game…";
    try {
      const r = await post("/api/track", { game: $("#trackInput").value });
      msg.style.color = "var(--good)";
      msg.textContent = `Now tracking “${r.title || r.game_id}”.`;
      $("#trackInput").value = "";
    } catch (err) {
      msg.style.color = "var(--bad)";
      msg.textContent = err.message;
    }
  };

  // live status + auto reload when a cycle finishes
  let lastCycle = null, wasRunning = false;
  async function pollStatus() {
    try {
      const s = await api("/api/status");
      renderStatus(s);
      const c = s.collector;
      if ((lastCycle !== null && c.last_cycle !== lastCycle) || (wasRunning && !c.running)) {
        if ($("#drawer").hidden) loadTab();
      }
      lastCycle = c.last_cycle;
      wasRunning = c.running;
      if (state.tab === "collector" && c.running && $("#drawer").hidden) loadCollector();
    } catch (e) {
      $("#statusDot").className = "dot err";
      $("#statusText").textContent = "Tracker is not running – start it with start.bat";
    }
  }
  setInterval(pollStatus, 5000);
  pollStatus();
  api("/api/money").then((M) => {
    if (M && M.settings && M.settings.per_play) { RATE = M.settings.per_play; CUR = M.settings.cur || "$"; }
  }).catch(() => {}).finally(route);
})();
