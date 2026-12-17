# Astro Tokens creator kit

Connect your own Astrocade game to **Astro Tokens**, the shared currency of David's (featherr) Astro games.
Players earn tokens by playing any Astro game and spend them in yours. You get **60%** of every token
spent in your game, paid into your Astro account **7 days** after each purchase.

The kit page: https://f34th3r.github.io/astrocade-stats/astro-menu/kit/

## How to join
1. Play any Astro game on Astrocade (for example Astro Plaza) for a few seconds, until the Astro pill in the corner shows your name.
2. Tap the pill → **Creator** → paste your game's Astrocade link → **Connect**. Astrocade confirms you own it.
   You get your **game id** (like `space-cards-1a2b`). The game starts *in review*.
3. Give `PROMPT.md` (with your game id filled in) to your AI. It adds the Astro helper, the shop buttons and
   the leaderboard format, and proposes products for your game.
4. On the Creator page, add the products (same ids as in the code). Test them in your draft: while your game is
   in review your own purchases are free and nobody else can buy.
5. Tell David (featherr) in the Astrocade Discord. He reviews your products and opens the shop.

## Rules
- The game never shows prices or balances itself, never asks for tokens another way and never imitates the
  Astro menu or its buttons. Buying happens only in the menu (hold to buy).
- Products fit the game and keep it fair for players who never buy. Random items show their odds, and the
  game uses exactly those odds.
- Price bands: small 20–60, medium 61–150, big 151–300, pass 300–1,500 tokens. Up to 20 products per game.
- A player can spend up to 1,000 tokens a day across all creator games.
- Every leaderboard score uses `Astro.leaderboardScore(real)`; the game shows `Astro.decodeScore(score)`.
- Items bought must arrive once and survive a reload (use `Astro.claim` after handing them out).
- Your share: 60%, held 7 days, then paid out. Up to 20,000 tokens a day per creator go out automatically;
  more waits for David's check. Refunded or fraudulent purchases take the share back, also after payout.
- Breaking the rules gets the shop closed and the creator account blocked. Ten games per creator at most.

## Files
- `PROMPT.md`: the prompt for your AI.
- `example/`: a tiny working example game (index.html, game.js, game_config.json).
- The helper itself: https://f34th3r.github.io/astrocade-stats/astro-menu/v1/astro-game.js
- Optional rooms for multiplayer: https://f34th3r.github.io/astrocade-stats/astro-menu/v1/astro-rooms.js
