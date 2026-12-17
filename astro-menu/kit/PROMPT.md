Add Astro Tokens to my Astrocade game. Astro Tokens is a shared premium currency used by many Astrocade games (made by David, "featherr"). Players earn tokens by playing any Astro game and spend them on items in my game; I get a share of what they spend. A locked menu from David's site handles the player's account, balance, prices and the "hold to buy" button. My game never sees tokens or prices and must never try to.

MY ASTRO GAME ID: GAME_ID_HERE
(I got it from the Creator page in the Astro menu after connecting my game. It looks like "space-cards-1a2b". If it still says GAME_ID_HERE, stop and ask me for it.)

Do these steps. Read the game's code first, then show me the plan for step 4 before you change anything.

1. LOAD THE HELPER
   - In index.html, load this before the game's own script:
     <script src="https://f34th3r.github.io/astrocade-stats/astro-menu/v1/astro-game.js"></script>
   - If your tools let you download files, you may instead save that file into the game's files as astro-game.js and load it from there (then the game works even if GitHub is slow). Never change its contents.
   - Leave every other file of the game as it is, apart from the changes below.

2. START IT (play mode only, once)
   In run(mode), only when mode === 'play':
     Astro.init({ lib: window.lib, game: 'GAME_ID_HERE', realScore: () => <the player's best score as a whole number, or 0> });
   - This puts a small pill (name and balance) in the top-right corner: 300 × 92 pixels at the game's 720-pixel width, 16 pixels from the top and the right edge. Keep that corner free of buttons, or pass corner: 'top-left' (or top: <pixels>) if the game's own top-right is busy.
   - The game must keep working while the menu loads, and if it never connects (no sign-in, no network). Never wait for Astro before letting the player play.
   - Astro.ready() resolves { verified, name, passes, reviewMode, reason }.

3. LEADERBOARD SCORES (only if the game has a leaderboard)
   The menu proves who the player is by writing one special score to this game's leaderboard. So every score the game writes must use the same format:
     lib.addPlayerScoreToLeaderboard(Astro.leaderboardScore(realScore))
   and every score the game shows from the leaderboard must be decoded:
     Astro.decodeScore(entry.score)
   - The real score must be a whole number below 9,000,000,000. If the game's scores can get bigger (idle and tycoon games), write a packed rank instead, for example exponent × 1000 + the first three digits, and show it decoded the same way.
   - The game must not declare a leaderboard sorted lowest-first (sort_ascending must be false).
   - Astrocade's own Scores screen will show big numbers (for example 1,520,124,995 for a real score of 1,520). That is expected.

4. DESIGN THE PRODUCTS (show me first)
   Look at what the game is about and propose 2 to 6 things players can buy with tokens that fit THIS game (a card game sells card packs, a racing game sells cars or boosts, a pet game sells eggs). For each one give me:
     product id (2–40 characters: a–z, 0–9, _ or -), name players see, kind, price in tokens, what it does in the game, and odds if it is random.
   Kinds and allowed prices:
     small  20–60     a short boost or a few consumables
     medium 61–150    a bundle or a better boost
     big    151–300   a large bundle
     pass   300–1500  something permanent (bought once)
   Rules:
   - Players earn about 300 tokens in 30 minutes of play (9 per active minute plus a daily reward). About 30 minutes of play should buy one big thing priced around 180 plus two small ones.
   - Nothing may make the game unfair for players who never buy (no "win button", no power that only payers can ever get). Cosmetics, time savers and convenience are fine.
   - Anything random must list its odds, and the odds in the game must match exactly.
   - A player can spend at most 1,000 tokens a day across all creator games, so keep prices sensible.
   After I agree, I add the products myself on the Creator page (you can't). The ids there must match the ids in the code exactly.

5. SELLING
   - Put a "Buy" button in the game's own shop or menu for each product. When pressed:
       const r = await Astro.buy('product_id');
       // r.status: 'bought' | 'cancelled' | 'failed'   (r.reason says why it failed, r.test is true for free test buys)
     The menu opens full screen with the real price and a hold-to-buy button. The game must not draw its own price, "are you sure" dialog or confirm button for it.
   - Give the item in ONE place, the purchase event, because it also fires at start for purchases the game never handed out (for example the game closed right after buying):
       Astro.on('purchase', (r) => {
         if (save.appliedPurchases.includes(r.purchaseId)) { Astro.claim(r.purchaseId); return; }
         giveItem(r.product);                     // r.product is the product id
         save.appliedPurchases.push(r.purchaseId); saveGame();
         Astro.claim(r.purchaseId);               // tells the server it was handed out
       });
     Keep appliedPurchases in the game's save (the last 200 are enough) so an item is never given twice.
   - Passes (kind pass): check Astro.hasPass('id') when needed, and listen to Astro.on('passes', list => ...), which fires after a pass is bought. Passes are kept by the server; don't store them only in the save.
   - Never show a price or balance yourself, never ask players for tokens any other way, never place anything over or next to the menu that looks like its buttons, and never fake a purchase result.
   - Astro.openProfile() opens the player's Astro profile (balance, daily reward, purchases). A small "Astro" or "Get tokens" button that calls it is welcome.

6. OPTIONAL: MULTIPLAYER
   Only if the game is better with other players in the same room. Load https://f34th3r.github.io/astrocade-stats/astro-menu/v1/astro-rooms.js and use AstroRooms.join('GAME_ID_HERE', roomName, { meta: () => ({ aid: Astro.profile && Astro.profile.accountId }), onJoin, onLeave, onEvent, onHost }). The player with the smallest id is the host; when the host leaves, onHost tells the next one. Shared things (enemies, timers, round results) must be run by the host and sent with room.emit(). Skip this if the game is single-player.

7. TEST
   - Save the game as a draft and open it on Astrocade while signed in as me. After a few seconds the pill shows my name.
   - My game starts "in review": while it is, I can buy my own products for free (the buy screen says "test purchase") and nobody else can buy. Test every product: the item arrives once, it survives a reload, a cancelled buy gives nothing, and the game still works when the menu says "Tap to retry".
   - Check the layout on a phone: nothing important under the pill.
   - Don't publish until I say so.

8. REVIEW
   When it works, I tell David (featherr) in the Astrocade Discord. He reviews the products and the game, then opens the shop. From then on I get my share of every purchase, paid into my Astro account 7 days later.

Explain to me in short, plain words what you changed and anything I still have to do (adding the products on the Creator page, testing on my phone).
