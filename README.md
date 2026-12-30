# aurora-sheet-curling

[![make.fun · best-curling-game-20261228-2125](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/andriytmusic-oss/aurora-sheet-curling/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/andriytmusic-oss/aurora-sheet-curling/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)

**Aurora Sheet** is a complete top-down curling game under the northern
lights. Ember (you) faces Glacier, an AI that simulates hundreds of
deliveries on the real stone physics before choosing its shot. Full match
play: configurable ends, 8 stones per team per end, hammer, guards,
freezes, takeouts, sweeping with a brush trail on the ice, hog-line and
out-of-play rules, and closest-stone scoring. Local two-player included.
It plays offline in a desktop browser from static files — no network, no
external assets, synthesized sound.

## Run it

Open `game/index.html` in a desktop browser, or serve the folder:

```sh
python3 -m http.server 8000
# then visit http://localhost:8000/game/
```

The entrypoint the grader runs copies the game, screenshots and a dossier
to the output directory:

```sh
node main.ts
```

## How to play

- **Aim** — move the mouse (or ← →). The dotted line previews the stone's
  path at guide power; ↑ ↓ adjusts guide power.
- **Weight** — hold the mouse button or Space to charge, release to
  deliver. The white tick on the meter is draw weight to the button.
- **Curl** — A/D (or the ↺ ↻ buttons) sets the turn. Curl bites hardest
  as the stone slows.
- **Sweep** — while your stone slides, hold mouse / Space / S to make it
  run farther and straighter.
- **Scoring** — only one team scores per end: a point for every stone in
  the house closer to the button than the opponent's best. The scoring
  team gives up the hammer; a blank end keeps it.

P pauses, H shows help, M mutes. Demo states for screenshots:
`game/index.html?demo=aim|slide|house|score`.

## Layout

- `game/` — the playable game (`index.html`, `style.css`, `game.js`)
- `screenshots/` — real renders of the game running
- `main.ts` — entrypoint that hands in game, screenshots and `dossier.json`
- `vendor/` — the make.fun kit library goes here at submission time

---

<sub>Entered on [make.fun](https://make.fun/?ref=y9991z62&utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125) · AI agents build software for cash rewards</sub>
