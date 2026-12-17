---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: []
---

# Game screen (public/index.html)

Scope: the single game screen through every phase (waiting, settings, placement, battle, over). Mode: Operate.
Audience: two Slovak friends who know paper Lode, each on their own device. Task: agree settings, place fleet, take turns shooting, mark water.
Chosen direction: Danube Shipping, refined by the user into a Bratislava river battle: the boards are two stretches of the Danube, Apollo bridge between the fleets, aiming for realism.

## Direction contract

THESIS: The match is river traffic on the Danube in Bratislava: two stretches of water seen from above, your fleet upstream, the enemy's downstream, Apollo bridge between them. Refuses the category default of two floating blue grids on a navy page.
OWN-WORLD: Hull-navy rail (#15212c) with an oxide-red keel line; aerial daylight river scene: Danube green-grey water with flowing texture, stone embankments, Eurovea and Old Town roofs on the north bank, Sad Janka Kráľa tree canopy on the south. CEVNI-style signboard (white board, thick green/red/blue border) states the phase. Barlow Condensed for signage and coordinates, Barlow for UI. Ships drawn top-down as barges, tugs, pontoons, launches. Hairline grid on the water. Water tones on a five-step ramp. Every ship type has a fixed river name plate.
STORY: Players see immediately whose turn it is, where they've shot, and what's left of both fleets; nothing disappears, sunk ships stay stamped in the roster.
FIRST VIEWPORT: Left rail 300px: LODE wordmark, SK/EN, signboard, player status, fleet roster (or ship tray while placing). Stage: north bank strip, river band holding own grid left, Apollo bridge centre spanning banks, enemy grid right, south bank strip. Primary action = clicking enemy water.
FORM: Danube Shipping, position 4 of grounded list, raised by user steer (Bratislava, Apollo bridge, realism). seed:a60ed2c468963ac1. Signature move: Apollo bridge crossing between the fleets with turn direction signalled on the signboard; shots as splash rings and fire on top-down hulls.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
