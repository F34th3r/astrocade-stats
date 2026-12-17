/*
 * Star Tap — the smallest working Astro Tokens game (example for creators).
 * Tap the star for points. Products (added on the Creator page with these exact ids):
 *   double_taps  small  30   2× points for 5 minutes
 *   gold_star    pass   400  golden star skin, forever
 * Shows: Astro.init, Astro.buy, the purchase event + Astro.claim with appliedPurchases in the save,
 * Astro.hasPass + the passes event, leaderboard scores in the Astro format, Astro.openProfile.
 */
const GAME_ID = 'star-tap-demo';            // ← your game id from the Creator page
const $ = (id) => document.getElementById(id);
let save = { best: 0, boostUntil: 0, appliedPurchases: [] };
let score = 0;

function saveGame() { try { window.lib.saveUserGameState(save); } catch (e) { /* offline */ } }
function hasGold() { return window.Astro && Astro.hasPass('gold_star'); }
function draw() {
  $('score').textContent = score.toLocaleString('en-US');
  $('best').textContent = 'Best ' + save.best.toLocaleString('en-US');
  $('star').className = hasGold() ? 'gold' : '';
  const left = Math.max(0, save.boostUntil - Date.now());
  $('boost').textContent = left > 0 ? '2× taps: ' + Math.ceil(left / 1000) + ' s' : '';
  $('buyGold').disabled = hasGold();
}

// Every leaderboard score uses the Astro format (the menu proves players on this leaderboard).
let lastSubmit = 0;
function submitBest() {
  if (Date.now() - lastSubmit < 5000) return;
  lastSubmit = Date.now();
  try { window.lib.addPlayerScoreToLeaderboard(Astro.leaderboardScore(save.best)); } catch (e) { /* not signed in */ }
}

// The one place where bought items are handed out (also fires at start for items not handed out yet).
function onPurchase(r) {
  if (!save.appliedPurchases.includes(r.purchaseId)) {
    if (r.product === 'double_taps') save.boostUntil = Math.max(Date.now(), save.boostUntil) + 5 * 60 * 1000;
    save.appliedPurchases.push(r.purchaseId);
    save.appliedPurchases = save.appliedPurchases.slice(-200);
    saveGame();
  }
  Astro.claim(r.purchaseId);
  draw();
}

async function run(mode) {
  try { const s = await window.lib.getUserGameState(); if (s && s.state) save = Object.assign(save, s.state); } catch (e) { /* new player */ }
  draw();
  if (mode !== 'play') return;

  $('star').onclick = () => {
    score += Date.now() < save.boostUntil ? 2 : 1;
    if (score > save.best) { save.best = score; saveGame(); submitBest(); }
    draw();
  };
  $('buyDouble').onclick = () => window.Astro && Astro.buy('double_taps');
  $('buyGold').onclick = () => window.Astro && Astro.buy('gold_star');
  $('astroBtn').onclick = () => window.Astro && Astro.openProfile();
  setInterval(draw, 1000);

  if (!window.Astro) return;   // the helper could not load: the game still works
  Astro.on('purchase', onPurchase);
  Astro.on('passes', draw);
  Astro.init({ lib: window.lib, game: GAME_ID, realScore: () => save.best });   // never wait for it
  Astro.ready().then(draw);
}
window.run = run;
