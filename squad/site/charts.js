/* Small SVG charts for Astro Squad. No libraries. Every chart redraws itself when its box changes size. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const full = (v) => (v === null || v === undefined ? "–" : Math.round(v).toLocaleString("en-US"));
  const short = (v) => {
    if (v === null || v === undefined) return "–";
    const a = Math.abs(v), f = (x, u) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)).replace(/\.0+$|(\.\d*[1-9])0+$/, "$1") + u;
    const s = a >= 1e9 ? f(a / 1e9, "B") : a >= 1e6 ? f(a / 1e6, "M") : a >= 1e4 ? f(a / 1e3, "K") : Math.round(a).toLocaleString("en-US");
    return (v < 0 ? "−" : "") + s;
  };
  const tip = () => document.getElementById("tip");
  function showTip(html, x, y) {
    const t = tip();
    t.innerHTML = html;
    t.hidden = false;
    const w = t.offsetWidth, h = t.offsetHeight;
    t.style.left = Math.max(8, Math.min(innerWidth - w - 8, x + 14 + w > innerWidth - 8 ? x - w - 14 : x + 14)) + "px";
    t.style.top = Math.max(8, Math.min(innerHeight - h - 8, y - h - 12 < 8 ? y + 18 : y - h - 12)) + "px";
  }
  const hideTip = () => { tip().hidden = true; };
  document.addEventListener("scroll", hideTip, { passive: true, capture: true });

  const ro = new ResizeObserver((es) => es.forEach((e) => {
    const d = e.target._draw;
    if (d && Math.abs(e.contentRect.width - (e.target._w || 0)) > 1) { e.target._w = e.contentRect.width; d(); }
  }));
  function mount(el, draw) {
    if (!el) return;
    el._draw = draw;
    el._w = el.clientWidth;
    draw();
    ro.observe(el);
  }
  function ticks(lo, hi, n = 4) {
    const span = hi - lo || 1, raw = span / n, p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(v);
    return out;
  }
  const dayFmt = (t) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Berlin" });
  const hourFmt = (t) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const longFmt = (t) => new Date(t * 1000).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Berlin" });

  /* lines: x = [unix], series = [{name, color, v}] */
  function lines(el, { x, series, h = 320, zero = false, fmt = short, label = "", hourly = false, area = false }) {
    mount(el, () => {
      const W = Math.max(280, el.clientWidth), small = W < 560;
      const ends = series.length > 1 && !small, L = 46, R = ends ? 118 : 12, T = 10, B = 26;
      const all = series.flatMap((s) => s.v).filter((v) => v !== null && v !== undefined);
      if (all.length < 2 || x.length < 2) { el.innerHTML = `<p class="none">Not enough history yet for this chart.</p>`; return; }
      let lo = zero ? 0 : Math.min(...all), hi = Math.max(...all);
      if (hi === lo) hi = lo + 1;
      if (!zero) lo = Math.max(0, lo - (hi - lo) * 0.05);
      hi += (hi - lo) * 0.04;
      const X = (i) => L + ((x[i] - x[0]) / (x[x.length - 1] - x[0])) * (W - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
      const xt = Math.max(2, Math.floor((W - L - R) / 90)), marks = [];
      for (let k = 0; k <= xt; k++) marks.push(Math.round((k * (x.length - 1)) / xt));
      const paths = series.map((s) => {
        let d = "", pen = false;
        s.v.forEach((v, i) => { if (v === null || v === undefined) { pen = false; return; } d += `${pen ? "L" : "M"}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`; pen = true; });
        const a = area && series.length === 1 ? `<path d="${d}L${X(s.v.length - 1).toFixed(1)} ${h - B}L${X(Math.max(0, s.v.findIndex((v) => v !== null))).toFixed(1)} ${h - B}Z" fill="${s.color}" opacity=".12"/>` : "";
        return a + `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
      }).join("");
      let labels = "";
      if (ends) {
        const pos = series.map((s) => ({ s, y: Y(s.v[s.v.length - 1] ?? lo) })).sort((a, b) => a.y - b.y);
        for (let i = 1; i < pos.length; i++) pos[i].y = Math.max(pos[i].y, pos[i - 1].y + 17);
        const over = pos[pos.length - 1].y - (h - B);
        if (over > 0) pos.forEach((p) => (p.y -= over));
        labels = pos.map((p) => `<circle cx="${W - R + 10}" cy="${p.y}" r="4" fill="${p.s.color}"/><text x="${W - R + 19}" y="${p.y + 4}" class="lbl">${esc(p.s.name)}</text>`).join("");
      }
      el.innerHTML = `<svg width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label)}">
        ${ticks(lo, hi).map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 7}" y="${Y(v) + 4}" class="ax" text-anchor="end">${fmt(v)}</text>`).join("")}
        ${marks.map((i, k) => `<text x="${X(i)}" y="${h - 7}" class="ax" text-anchor="${k === 0 ? "start" : k === xt ? "end" : "middle"}">${hourly ? hourFmt(x[i]) : dayFmt(x[i])}</text>`).join("")}
        ${paths}${labels}<g class="cross" visibility="hidden"><line y1="${T}" y2="${h - B}" class="crossline"/>${series.map((s) => `<circle r="4.5" fill="${s.color}" stroke="var(--card)" stroke-width="2"/>`).join("")}</g>
        <rect x="${L}" y="0" width="${W - L - R}" height="${h}" fill="transparent"/></svg>`;
      const svg = el.firstElementChild, g = svg.querySelector(".cross");
      const move = (e) => {
        const box = svg.getBoundingClientRect(), px = ((e.clientX - box.left) / box.width) * W;
        const want = x[0] + ((px - L) / (W - L - R)) * (x[x.length - 1] - x[0]);
        let i = 0;
        for (let k = 1; k < x.length; k++) if (Math.abs(x[k] - want) < Math.abs(x[i] - want)) i = k;
        g.setAttribute("visibility", "visible");
        g.firstElementChild.setAttribute("x1", X(i)); g.firstElementChild.setAttribute("x2", X(i));
        [...g.querySelectorAll("circle")].forEach((c, k) => { const v = series[k].v[i]; c.setAttribute("visibility", v === null || v === undefined ? "hidden" : "inherit"); if (v !== null && v !== undefined) { c.setAttribute("cx", X(i)); c.setAttribute("cy", Y(v)); } });
        showTip(`<b>${longFmt(x[i])}${hourly ? ", " + hourFmt(x[i]) : ""}</b>` + [...series].sort((a, b) => (b.v[i] ?? -1) - (a.v[i] ?? -1)).map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}<em>${full(s.v[i])}</em></span>`).join(""), e.clientX, e.clientY);
      };
      const out = () => { g.setAttribute("visibility", "hidden"); hideTip(); };
      svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", out);
    });
  }

  /* bars, stacked when there is more than one series */
  function bars(el, { x, series, h = 240, label = "", tipHead = longFmt, xl = dayFmt }) {
    mount(el, () => {
      const W = Math.max(260, el.clientWidth), L = 46, R = 4, T = 8, B = 24, n = x.length;
      const sums = x.map((_, i) => series.reduce((a, s) => a + (s.v[i] || 0), 0)), hi = Math.max(1, ...sums) * 1.04;
      const bw = (W - L - R) / n, gap = bw > 7 ? 2 : bw > 3 ? 1 : 0, Y = (v) => T + (1 - v / hi) * (h - T - B);
      const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L) / 74))));
      el.innerHTML = `<svg width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label)}">
        ${ticks(0, hi, 3).map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 7}" y="${Y(v) + 4}" class="ax" text-anchor="end">${short(v)}</text>`).join("")}
        ${x.map((_, i) => { let acc = 0; return series.map((s) => { const v = s.v[i] || 0; if (!v) return ""; const y1 = Y(acc + v), hh = Y(acc) - y1; acc += v; return `<rect x="${(L + i * bw + gap / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${Math.max(0.8, bw - gap).toFixed(1)}" height="${Math.max(0.6, hh - (series.length > 1 && hh > 4 ? 1.5 : 0)).toFixed(1)}" fill="${s.color}"/>`; }).join(""); }).join("")}
        ${x.map((t, i) => (i % every === 0 && L + (i + 0.5) * bw < W - 18 ? `<text x="${L + (i + 0.5) * bw}" y="${h - 6}" class="ax" text-anchor="middle">${xl(t)}</text>` : "")).join("")}
        <rect class="hl" x="0" y="${T}" width="${bw}" height="${h - T - B}" visibility="hidden"/></svg>`;
      const svg = el.firstElementChild, hl = svg.querySelector(".hl");
      const move = (e) => {
        const box = svg.getBoundingClientRect(), i = Math.floor((((e.clientX - box.left) / box.width) * W - L) / bw);
        if (i < 0 || i >= n) return out();
        hl.setAttribute("x", L + i * bw); hl.setAttribute("visibility", "visible");
        showTip(`<b>${esc(tipHead(x[i]))}</b>` + series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}<em>${full(s.v[i])}</em></span>`).join("") + (series.length > 1 ? `<span class="sum">Together<em>${full(sums[i])}</em></span>` : ""), e.clientX, e.clientY);
      };
      const out = () => { hl.setAttribute("visibility", "hidden"); hideTip(); };
      svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", out);
    });
  }

  /* weekday by hour, one hue: stronger means more */
  function heat(el, grid, color, unit = "plays an hour") {
    const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], hi = Math.max(1, ...grid.flat().map((v) => v || 0)), lo = Math.min(...grid.flat().filter((v) => v !== null));
    el.innerHTML = `<div class="heat" role="img" aria-label="Average ${unit} by weekday and hour">${grid.map((row, d) => `<span class="hd">${names[d]}</span>` + row.map((v, h) => `<i data-d="${d}" data-h="${h}" style="background:color-mix(in srgb, ${color} ${v === null ? 0 : Math.round(6 + 94 * ((v - lo) / (hi - lo || 1)) ** 1.2)}%, var(--sunk))"></i>`).join("")).join("")}<span></span>${[0, 6, 12, 18].map((h) => `<span class="hh" style="grid-column:${h + 2}/span 6">${String(h).padStart(2, "0")}:00</span>`).join("")}</div>`;
    const box = el.firstElementChild, on = (e) => {
      const c = e.target.closest("i[data-d]");
      if (!c) return hideTip();
      showTip(`<b>${names[c.dataset.d]}, ${String(c.dataset.h).padStart(2, "0")}:00</b><span>${full(grid[c.dataset.d][c.dataset.h])} ${unit}</span>`, e.clientX, e.clientY);
    };
    box.addEventListener("pointermove", on); box.addEventListener("pointerdown", on); box.addEventListener("pointerleave", hideTip);
  }

  /* squarified treemap: items = [{id, v, name, color, img}] sorted from big to small */
  function treemap(el, items, { h = 460, label = "" } = {}) {
    mount(el, () => {
      const W = el.clientWidth, total = items.reduce((a, b) => a + b.v, 0), out = [];
      let x = 0, y = 0, w = W, hh = h, rest = items.map((i) => ({ ...i, a: (i.v / total) * W * h }));
      const worst = (row, s) => { const S = row.reduce((a, b) => a + b.a, 0); return Math.max((s * s * row[0].a) / (S * S), (S * S) / (s * s * row[row.length - 1].a)); };
      while (rest.length) {
        const side = Math.min(w, hh), row = [rest[0]];
        let i = 1;
        while (i < rest.length && worst([...row, rest[i]], side) <= worst(row, side)) row.push(rest[i++]);
        rest = rest.slice(i);
        const S = row.reduce((a, b) => a + b.a, 0), thick = S / side;
        let p = 0;
        row.forEach((r) => { const len = r.a / thick; out.push(w >= hh ? { r, x, y: y + p, w: thick, h: len } : { r, x: x + p, y, w: len, h: thick }); p += len; });
        if (w >= hh) { x += thick; w -= thick; } else { y += thick; hh -= thick; }
      }
      el.innerHTML = `<div class="tree" style="height:${h}px" role="group" aria-label="${esc(label)}">${out.map((o) => { const big = o.w > 66 && o.h > 40; return `<button type="button" ${big ? 'class="has"' : 'tabindex="-1"'} data-game="${esc(o.r.id)}" aria-label="${esc(o.r.name)}, ${full(o.r.v)} plays" style="left:${o.x.toFixed(1)}px;top:${o.y.toFixed(1)}px;width:${Math.max(1, o.w - 2).toFixed(1)}px;height:${Math.max(1, o.h - 2).toFixed(1)}px;background:${o.r.color}">${big ? `<b style="-webkit-line-clamp:${Math.max(1, Math.floor((o.h - 14 - (o.h > 58 ? 20 : 0)) / 16))}">${esc(o.r.name)}</b>${o.h > 58 ? `<span>${short(o.r.v)}</span>` : ""}` : ""}</button>`; }).join("")}</div>`;
      const by = Object.fromEntries(items.map((i) => [i.id, i])), box = el.firstElementChild;
      box.addEventListener("pointermove", (e) => { const b = e.target.closest("button"); if (!b) return hideTip(); const i = by[b.dataset.game]; showTip(`<b>${esc(i.name)}</b><span><i style="background:${i.color}"></i>${esc(i.who)}<em>${full(i.v)}</em></span>`, e.clientX, e.clientY); });
      box.addEventListener("pointerleave", hideTip);
    });
  }

  /* one dot per game: plays (log) against a rate */
  function dots(el, pts, { h = 380, yl = "", label = "" }) {
    mount(el, () => {
      const W = Math.max(280, el.clientWidth), L = 44, R = 12, T = 32, B = 40;
      const lx = pts.map((p) => Math.log10(p.x)), x0 = Math.floor(Math.min(...lx)), x1 = Math.max(...lx) + 0.08, ys = pts.map((p) => p.y).sort((a, b) => a - b), y1 = ys[Math.floor(ys.length * 0.985)] * 1.12;
      const X = (v) => L + ((Math.log10(v) - x0) / (x1 - x0)) * (W - L - R), Y = (v) => T + (1 - Math.min(v, y1) / y1) * (h - T - B), xt = [];
      for (let k = x0; k <= x1; k++) xt.push(10 ** k);
      el.innerHTML = `<svg width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label)}">
        ${ticks(0, y1).map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 7}" y="${Y(v) + 4}" class="ax" text-anchor="end">${v}</text>`).join("")}
        ${xt.map((v) => `<text x="${X(v)}" y="${h - 22}" class="ax" text-anchor="middle">${short(v)}</text>`).join("")}
        <text x="${(L + W - R) / 2}" y="${h - 4}" class="ax" text-anchor="middle">Plays</text><text x="${L}" y="14" class="ax" dx="-38">${esc(yl)}</text>
        ${pts.map((p, i) => `<circle cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="5" fill="${p.color}" fill-opacity=".78" stroke="var(--card)" stroke-width="1.2" data-i="${i}" data-game="${esc(p.id)}" class="dot"/>`).join("")}</svg>`;
      const svg = el.firstElementChild;
      const near = (e) => { const b = svg.getBoundingClientRect(), mx = ((e.clientX - b.left) / b.width) * W, my = ((e.clientY - b.top) / b.height) * h; let best = null, bd = 22 * 22; pts.forEach((p) => { const d = (X(p.x) - mx) ** 2 + (Y(p.y) - my) ** 2; if (d < bd) { bd = d; best = p; } }); return best; };
      const on = (e) => { const p = near(e); if (!p) return hideTip(); showTip(`<b>${esc(p.name)}</b><span><i style="background:${p.color}"></i>${esc(p.who)}<em>${full(p.x)} plays</em></span><span>${esc(yl)}<em>${p.y.toFixed(1)}</em></span>`, e.clientX, e.clientY); };
      svg.addEventListener("pointermove", on); svg.addEventListener("pointerdown", on); svg.addEventListener("pointerleave", hideTip);
    });
  }

  function spark(v, color, w = 84, h = 26) {
    const a = (v || []).filter((x) => x !== null);
    if (a.length < 3) return "";
    const lo = Math.min(...a), hi = Math.max(...a), p = a.map((y, i) => `${((i / (a.length - 1)) * w).toFixed(1)},${(h - 2 - ((y - lo) / (hi - lo || 1)) * (h - 4)).toFixed(1)}`).join(" ");
    return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${p}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }
  window.SQ = { esc, full, short, lines, bars, heat, treemap, dots, spark, showTip, hideTip, dayFmt, hourFmt, longFmt };
})();
