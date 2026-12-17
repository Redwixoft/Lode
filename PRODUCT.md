# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Delegated: Node.js server (Express-free, plain `http` + `ws` WebSockets) holding game state in memory, serving a static HTML/CSS/JS client. No database for the test version; Neon PostgreSQL is available later if persistence is needed. Target host: Railway (single service, listens on `PORT`).

## Users

Two people who already know the paper game "Lode" (Battleship / Sea Battle), most likely friends or colleagues in Slovakia, each on their own device, playing one match together in real time.

## Product Purpose

An online version of Lode: two players join the same game, agree on settings, place their fleets on a grid, then take turns shooting at the opponent's grid until one fleet is sunk. Success for the test version is that two people can open the page, play a full match end to end without explanations, and refresh without losing their seat.

## Operating Context

- No lobby and no accounts in the test version: there is one game; the first two visitors take the two seats, anyone else sees the game is full.
- Phases: waiting for players → settings agreement → ship placement → battle → game over (rematch).
- Mirrors the paper ritual: your own grid with your ships, and the opponent's grid where you record shots and your own notes.

## Capabilities and Constraints

- Grid is 10×10 by default; size must be configurable later.
- Ships are polyomino shapes, not only straight lines. Default fleet: 1× four-cell line, 3× three-cell line, 2× 2×2 square (four cells), 2× two-cell line. New shapes must be addable later.
- The fleet (how many ships of which type) is chosen at the start of each game.
- Ships may not touch, not even diagonally.
- Turns are strict (one shot each) by default; "hit shoots again" is an optional setting.
- Any settings change must be agreed by both players (one proposes, the other accepts).
- Players can mark cells on the opponent grid as "water" (their own notes, not shots) when they are sure no ship is there.
- Interface is bilingual: Slovak and English, switchable.

## Product Principles

1. Feel like the paper game you already know; no rules to learn beyond it.
2. Both players always know whose turn it is and what the game is waiting for.
3. Fairness is enforced by the server: a player never receives the opponent's ship positions.
4. Built to grow: grid size, ship shapes and rules are data, not hard-coded layout.
