# Astro Menu

The locked part of **Astro Tokens**, David's shared currency for Astrocade games.
Every connected game shows this page in a small frame. The game cannot read it or press its
buttons, so the player's session, balance and prices stay here and on the server.

- `v1/index.html`, `v1/menu.js`, `v1/menu.css`: the menu (profile pill, profile sheet,
  daily reward, buy sheet with hold-to-confirm).
- `v1/astro-game.js`: the small helper a game includes. It holds no secrets.
- `v1/astro-rooms.js`: optional peer-to-peer rooms (host migration) for multiplayer games.
- `kit/`: the creator kit page, the prompt for creators (`kit/PROMPT.md`) and the Star Tap example.

Published at `https://f34th3r.github.io/astrocade-stats/astro-menu/v1/` by the `collect`
workflow, which copies this folder into the site before each deploy.

Rules for changes: never break the messages listed at the top of `v1/menu.js`; an incompatible
change goes into a new `v2/` folder so games on v1 keep working.
