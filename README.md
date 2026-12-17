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
5. **Over**: both press Rematch to return to settings; the starting player alternates. Each finished round goes into both players' logbooks.

## Arsenal

Agreed in settings like the fleet (0–3 of each; by default 1 of each and 2 mines). Fired weapons are used instead of a shot.

- **Bomb**: strikes a 2×2 square.
- **Torpedo**: runs along a row from the left or right edge (`R` switches) and strikes the first ship or decoy it meets. Water it crosses becomes known water; with no ship in the row, it crosses the whole row.
- **Lookout**: counts every ship cell (decoys too) in one column; the count stays on the column label. Passes the turn.
- **Decoy**: a 1×1 fake placed with your ships (it keeps clear of them). It reports a hit, and unmasks only once the water on all its sides has been shot.
- **Mine**: laid in the enemy's waters during placement. All mines go off when the battle starts, striking whatever lies there.

With "A hit shoots again", a bomb or torpedo that hits keeps the turn.

## Logbook (profiles)

Click your name in the harbour, or any player's name, to open their logbook: games, wins, win rate, accuracy, ships sunk and lost, streaks, fastest win, weapons used, rivals with head-to-head scores, and the last 20 games. Stats are saved with the accounts (`profile` rows in the same storage). Rounds finished before this update are not counted.

## Adding ship shapes

Ship types live in `public/shared/rules.js` (`SHIP_TYPES`). Add an entry with an id, its cells as `[row, col]` offsets, Slovak and English names, and the Slovak grammatical gender. Rotations and mirror images are derived automatically, and the settings screen lists it at once. Straight ships and the 2×2 pontoon have their own top-down drawings in `public/scene.js`. Any other shape is drawn as deck plates.

## Map data

The river banks are drawn from OpenStreetMap data, © OpenStreetMap contributors, available under the Open Database Licence (ODbL). The credit is shown on the map.
