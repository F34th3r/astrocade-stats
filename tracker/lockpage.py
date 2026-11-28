"""Lock screen of the published dashboard (see tracker/access.py for how the codes work).

The page's data files are encrypted. This screen asks for an access code (or takes it from a
#k=CODE link), opens the matching key slot in access.json, decrypts the data in the browser and
hands it to the dashboard. The code is remembered on this device until it expires; at expiry
the page locks itself again."""

CSS = """
#lock { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px; background: var(--bg); }
#lock .box { width: 100%; max-width: 380px; background: var(--surface); border: 1px solid var(--border);
  border-radius: 14px; box-shadow: 0 8px 30px rgba(16,24,40,.08); padding: 26px 24px 22px; text-align: center; }
#lock, #lock * { box-sizing: border-box; }
#lock { font-family: Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); }
#lock .logo { display: inline-block; }
#lock .logo svg { width: 40px; height: 40px; display: block; }
#lock .logo rect { fill: var(--accent); }
#lock .logo path { stroke: #fff; stroke-width: 3; fill: none; stroke-linecap: round; stroke-linejoin: round; }
#lock h1 { margin: 12px 0 4px; font-size: 22px; font-weight: 650; letter-spacing: -.01em; }
#lock p { margin: 0; color: var(--muted); font-size: 14px; }
#lock form { margin-top: 18px; display: grid; gap: 10px; }
#lock input { font: 600 17px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .05em; text-align: center;
  text-transform: uppercase; padding: 13px 8px; border: 1px solid var(--border-strong); border-radius: 10px;
  background: var(--surface-2); color: var(--text); width: 100%; }
#lock input:focus { outline: 2px solid var(--accent); outline-offset: 1px; border-color: transparent; }
#lock button { font: 600 15px Inter, system-ui, sans-serif; padding: 12px; border: 0; border-radius: 10px;
  background: var(--accent); color: #fff; cursor: pointer; }
#lock button:disabled { opacity: .6; cursor: progress; }
#lock .err { color: var(--bad); min-height: 1.4em; font-size: 13px; margin-top: 10px; }
#accessPill { position: fixed; right: 14px; bottom: 14px; z-index: 50; font-size: 12px; color: var(--text-2);
  background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 6px 12px;
  box-shadow: var(--shadow); font-variant-numeric: tabular-nums; }
#accessPill.soon { color: var(--bad); border-color: #f3c3bd; }
"""

HTML = """
<div id="lock"><div class="box">
  <span class="logo" aria-hidden="true"><svg viewBox="0 0 32 32"><rect width="32" height="32" rx="7"/><path d="M8 22l5-7 4 4 7-9"/></svg></span>
  <h1>Astrocade Tracker</h1>
  <p id="lockMsg">Enter your access code.</p>
  <form id="lockForm" autocomplete="off">
    <input id="lockCode" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" aria-label="Access code">
    <button id="lockBtn" type="submit">Unlock</button>
  </form>
  <div class="err" id="lockErr"></div>
</div></div>
"""

JS = r"""
<script>
/* Access codes: the data is encrypted; a valid code opens this build's key (tracker/access.py). */
(() => {
  const STORE = "astroAccess";
  const ENDED = "Your access has ended. Enter a new code.";
  const $ = (id) => document.getElementById(id);
  const enc = new TextEncoder();
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const norm = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  const dashed = (c) => c.replace(/(.{4})(?=.)/g, "$1-");
  const now = () => Date.now() / 1000;
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(STORE) || "null"); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem(STORE, JSON.stringify(v)); } catch (e) {} },
    clear() { try { localStorage.removeItem(STORE); } catch (e) {} },
  };
  let resolveData;
  window.__astroData = new Promise((r) => { resolveData = r; });

  const meta = fetch("access.json?t=" + Date.now(), { cache: "no-store" }).then((r) => {
    if (!r.ok) throw new Error("access.json " + r.status);
    return r.json();
  });

  async function tryCode(code, prefer) {
    const M = await meta;
    const slots = M.slots.filter((s) => s.exp > now()).sort((a, b) => (b.id === prefer) - (a.id === prefer));
    const base = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveKey"]);
    for (const s of slots) {
      const kek = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: unb64(s.salt), iterations: M.iter },
        base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      try {
        const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv), additionalData: enc.encode(s.id + "|" + s.exp) }, kek, unb64(s.key));
        return { slot: s, meta: M, key: await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]) };
      } catch (e) { /* not this slot */ }
    }
    return null;
  }

  async function load(file, name, key) {
    const r = await fetch(file);
    if (!r.ok) throw new Error(name + " " + r.status);
    const buf = new Uint8Array(await r.arrayBuffer());
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12), additionalData: enc.encode(name) }, key, buf.slice(12));
    const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text());
  }

  function pill(exp) {
    const el = document.createElement("div");
    el.id = "accessPill";
    document.body.appendChild(el);
    const tick = () => {
      const left = exp - now();
      if (left <= 0) { store.clear(); location.replace(location.pathname + "?ended=1"); return; }
      const m = Math.floor(left / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
      el.textContent = "Access ends in " + (d >= 2 ? d + " days" : h >= 1 ? h + " h " + (m % 60) + " min" : m >= 1 ? m + " min" : Math.ceil(left) + " s");
      el.className = left < 300 ? "soon" : "";
    };
    tick();
    setInterval(tick, 1000);
  }

  async function unlock(code, fromStore) {
    const btn = $("lockBtn"), err = $("lockErr");
    btn.disabled = true; btn.textContent = "Checking…"; err.textContent = "";
    try {
      const saved = store.get();
      const hit = await tryCode(code, saved && saved.code === code ? saved.id : null);
      if (!hit) {
        if (fromStore) { store.clear(); $("lockMsg").textContent = ENDED; $("lockCode").value = ""; }
        else err.textContent = "This code is wrong, expired or was revoked.";
        return;
      }
      btn.textContent = "Opening…";
      const f = hit.meta.files;
      const data = await Promise.all([load(f["snapshot.json"], "snapshot.json", hit.key), load(f["details.json"], "details.json", hit.key)]);
      store.set({ code, id: hit.slot.id, exp: hit.slot.exp });
      resolveData(data);
      $("lock").remove();
      pill(hit.slot.exp);
    } catch (e) {
      err.textContent = "Could not open the data (" + e.message + "). Try again in a minute.";
    } finally {
      if ($("lockBtn")) { btn.disabled = false; btn.textContent = "Unlock"; }
    }
  }

  const input = $("lockCode");
  input.addEventListener("input", () => { input.value = dashed(norm(input.value).slice(0, 20)); });
  $("lockForm").addEventListener("submit", (e) => { e.preventDefault(); unlock(norm(input.value), false); });

  const fromLink = (location.hash.match(/[#&]k=([^&]+)/) || [])[1];
  const ended = location.search.includes("ended=1");
  if (fromLink || ended) history.replaceState(null, "", location.pathname);  // keep the code out of the address bar
  const saved = store.get();
  if (ended || (saved && saved.exp <= now())) { store.clear(); $("lockMsg").textContent = ENDED; }
  const live = store.get();
  if (fromLink) { const c = norm(decodeURIComponent(fromLink)); input.value = dashed(c); unlock(c, false); }
  else if (live) { input.value = dashed(live.code); unlock(live.code, true); }
  else input.focus();
})();
</script>
"""
