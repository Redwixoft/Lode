# Lode

Online Lode (Battleship) for two players, on the Danube in Bratislava.

## Run locally

```
npm install
npm start
```

Open http://localhost:3000 and sign in with a name and a password. A new name creates an account; the same name and password sign you in on any device, so a game started on the computer continues on the phone (both can be open at once).

The **harbour** (lobby) lists every game: your own first, with whose turn it is, then open games to join or watch. Watchers see every shot and every sunk ship, but afloat ships only once the game is over, so a second tab gives nobody an edge.

Each browser tab keeps its own sign-in, so two players can test in two tabs of one browser; a new tab starts with the last account used.

`npm test` runs the game-logic and account tests.

## Storage

Accounts, sign-ins and games are saved, so a restart picks up where every game was.

- Locally: `data/lode.json` (set `LODE_DATA_FILE` to move it).
- With `DATABASE_URL` set (e.g. Neon Postgres): one table, `lode_kv`, created on first start.

Passwords are stored as scrypt hashes; the browser keeps only a random sign-in token, and the server stores only that token's hash. Failed sign-ins are limited to 10 per 10 minutes per name and per IP.

## Deploy to Railway

Create a service from this folder or repository. Railway runs `npm start`, and the server listens on `PORT`. Set `DATABASE_URL` to your Neon connection string so accounts and games survive redeploys (Railway's disk is wiped on each deploy, so the local JSON file is only for development).

## Game flow

1. **Waiting**: the player who started the game is seated; share the link or let the other player join from the harbour.
2. **Settings**: fleet (ships per type), grid size (8–12), turn rule. A change is a proposal; the other player accepts or declines. Both press "Agree and play".
3. **Placement**: pick a ship, click the grid; `R` or right-click rotates; click a placed ship to pick it up. Ships may not touch, not even diagonally.
4. **Battle**: click enemy waters to shoot. Right-click (or the Mark water mode, or `M`) marks a cell as water. Water around a sunk ship is marked automatically.
5. **Over**: both press Rematch to return to settings; the starting player alternates.

## Adding ship shapes

Ship types live in `public/shared/rules.js` (`SHIP_TYPES`). Add an entry with an id, its cells as `[row, col]` offsets, Slovak and English names, and the Slovak grammatical gender. Rotations and mirror images are derived automatically, and the settings screen lists it at once. Straight ships and the 2×2 pontoon have their own top-down drawings in `public/scene.js`. Any other shape is drawn as deck plates.

## Map data

The river banks are drawn from OpenStreetMap data, © OpenStreetMap contributors, available under the Open Database Licence (ODbL). The credit is shown on the map.
