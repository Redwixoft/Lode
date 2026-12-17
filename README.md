# Lode

Online Lode (Battleship) for two players, on five Slovak waters.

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

## Battlefields

Whoever starts a game picks its battlefield in the harbour (the last choice is remembered on that device). Each is a top-down OpenStreetMap map with the shorelines as they are. The map zooms in until the water covers both boards, which lie straight on it; the gap between them is the middle of the water.

| Battlefield | Water | Between the fleets |
|---|---|---|
| Bitka o Bratislavu | Danube | Starý most |
| Bitka o Liptov | Liptovská Mara | open water |
| Bitka o Zemplín | Zemplínska šírava | open water |
| Bitka o Banskú Bystricu | Hron | open river: its straightest stretch near the centre, clear of bridges |
| Bitka o Tatry | Štrbské pleso | open water |

The list lives in `public/shared/places.js` (names, the water, default room names from around it). A game keeps its battlefield; rooms saved before battlefields existed are in Bratislava.

The maps in `public/map/` (one SVG per place and `maps.json` with scale, bridges and labels) are built with:

```
node tools/maps/fetch.mjs osm        # OpenStreetMap download, a few minutes
node tools/maps/build-places.mjs osm public
```

`public/app.js` (`layoutMap`) finds the least zoom at which the water under the boards (`band` in `maps.json`: the banks every few metres along the water) is a little taller than the boards and runs their whole width, and moves the map under them; names a board would cover are left out.

## Game flow

1. **Waiting**: the player who started the game is seated; share the link or let the other player join from the harbour.
2. **Settings**: fleet (ships per type), grid size (8–12), turn rule, time per turn (no limit by default; 30 s to 5 min, and a player who runs out of time loses the turn; the clock waits while nobody has the game open). A change is a proposal; the other player accepts or declines. Both press "Agree and play".
3. **Placement**: pick a ship, click the grid; `R` or right-click rotates; click a placed ship to pick it up. Ships may not touch, not even diagonally.
4. **Battle**: a big "Your turn" sign over enemy waters says whose turn it is. Click enemy waters to shoot. Right-click, a long press on a touch screen, the Mark water mode or `M` marks a cell as water. Water around a sunk ship is marked automatically.
5. **Over**: a result card over the boards says who won and who lost and compares both players (shots, hits, accuracy, ships sunk and lost, longest run of hits, weapons used, shots into decoys); "Look at the boards" puts it aside, and a strip above the enemy board keeps the result and brings the card back. Both press Rematch to return to settings; the starting player alternates. Each finished round goes into both players' logbooks.

## Playing the computer

"Play the computer" in the harbour opens a room with the computer in the second seat. It agrees to any settings you propose, places its fleet at random and asks for a rematch when you do. It sees only what a player sees: it counts where the ships still afloat could lie, given every shot, sunk ship, the no-touch rule and its lookout's counts, and shoots the likeliest cell; after a hit it finishes that ship. While searching it uses the lookout early, then the bomb on the likeliest 2×2 patch and the torpedo down the emptiest row. The logic is in `bot.js`. Games against the computer count in your logbook.

## Arsenal

Agreed in settings like the fleet (0–3 of each; by default 1 of each and 2 mines). Fired weapons are used instead of a shot.

- **Bomb**: strikes a 2×2 square.
- **Torpedo**: runs along a row from the left or right edge (`R` switches) and strikes the first ship or decoy it meets. Water it crosses becomes known water; with no ship in the row, it crosses the whole row.
- **Lookout**: counts every ship cell (decoys too) in one column; the count stays on the column label. Passes the turn.
- **Decoy**: a 1×1 fake placed with your ships (it keeps clear of them). It reports a hit, and unmasks only once the water on all its sides has been shot.
- **Mine**: laid in the enemy's waters during placement. All mines go off when the battle starts, striking whatever lies there.

With "A hit shoots again", a bomb or torpedo that hits keeps the turn.

## Logbook (profiles)

Click your name in the harbour, or any player's name, to open their logbook: games, wins, win rate, accuracy, ships sunk and lost, streaks, fastest win, weapons used, rivals with head-to-head scores, and the last 20 games. The logbook also lists all 26 achievements, earned (with the date) and not yet earned, folded under their heading until opened; six of them are for winning on each battlefield and on all five (wins from before battlefields existed count as Bratislava), and in your own logbook you can change your password (your other devices are signed out) or delete the account (it leaves every game and frees the name). Stats are saved with the accounts (`profile` rows in the same storage). Rounds finished before this update are not counted.

## Adding ship shapes

Ship types live in `public/shared/rules.js` (`SHIP_TYPES`). Besides the straight ships and the pontoon there is a T-shaped seaplane (Hydroplán) and a destroyer (Torpédoborec, a five-cell hull with two turrets); both are off in the default fleet. Add an entry with an id, its cells as `[row, col]` offsets, Slovak and English names, and the Slovak grammatical gender. Rotations and mirror images are derived automatically, and the settings screen lists it at once. Straight ships, the pontoon, the seaplane and the destroyer have their own top-down drawings in `public/scene.js` (a shaped drawing is made once and turned to fit, see `SHAPED`). Any other shape is drawn as deck plates.

## Map data

The battlefield maps are drawn from OpenStreetMap data, © OpenStreetMap contributors, available under the Open Database Licence (ODbL). The credit is shown on the map.
