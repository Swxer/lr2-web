# LEGO Racers 2 · Web

A fan-made browser port of **LEGO Racers 2** (2001), built with TypeScript, Vite and
Three.js. The game reads assets from your own copy of the original PC release; no
copyrighted game data is distributed with this repository.

## Status

| Area | State |
| --- | --- |
| GTC archive extraction | ✅ `npm run assets` unpacks all 5,767 files |
| Asset catalog | ✅ `public/game/manifest.json` |
| Format recon | ✅ TDF, MIP, WRL and MDL2/GEO1 decoded — see [`docs/formats.md`](docs/formats.md) |
| Save system | ✅ local autosave, download, import, versioned JSON |
| App shell | ✅ title, garage and race select screens |
| Sandy Bay tracks | ✅ four circuits, terrain, scenery, road, checkpoints |
| Race physics / AI | ✅ arcade handling, four-car races, laps, results |

## Getting started

Requires **Node.js 20+** and a copy of the game's install files.

1. Put the original game files in `game-data/install/`. The extractor needs:
   - `GAMEDATA.GTC`
   - `FILELIST.INF`
   - `COMPRESS.INF`
2. Extract and catalog the assets:

   ```bash
   npm install
   npm run assets
   ```

   This writes `game-data/extracted/` plus the browser assets in
   `public/game/` (terrain, models, textures, world metadata and the manifest).
   Both directories are gitignored.
3. Start the dev server:

   ```bash
   npm run dev
   ```

Other scripts:

| Script | Purpose |
| --- | --- |
| `npm run assets:extract` | Extract `GAMEDATA.GTC` only |
| `npm run assets:verify` | Print file counts and sizes without writing |
| `npm test` | Save-format unit tests (Vitest) |
| `npm run build` | Type-check and build for production |

If assets are missing the site still runs in a limited mode and shows an
"Assets not built" badge.

## Racing

Start a game, open the garage and choose **Choose track**. Sandy Bay currently has
four circuits built from the original AI paths, checkpoints and start grids:

| Track | Character |
| --- | --- |
| Cove Circuit | A tight seaside loop through the harbour |
| Beach Sprint | Flat out along the beach with wide sweeping turns |
| Dune Pass | Long dune switchbacks and a climb through the rocks |
| Island Grand Prix | The full island circuit |

Controls:

| Key | Action |
| --- | --- |
| `W` / `↑` | Accelerate |
| `S` / `↓` | Brake and reverse |
| `A` `D` / `←` `→` | Steer |
| `Space` | Handbrake |
| `R` | Reset to the nearest point on the track |
| `Esc` | Not bound; use the on-screen **Quit** button |

Checkpoints must be passed in order. Cross the start/finish gate after all
checkpoints to complete a lap; finish two laps to record a result. Winning a race
for the first time awards a gold brick, and your best lap is written to the save.

## Save files

Progress lives in `localStorage` and can be exported as a single portable file:

- **Download save** writes `LR2-<driver>-<date>.lr2save` (versioned JSON).
- **Import save** validates the file, migrates older versions, and replaces the
  current save after confirmation.
- With no save present, the title screen offers **Start new game**; otherwise it
  shows **Continue as <driver>**.

Schema lives in `src/save/types.ts`:

```jsonc
{
  "format": "lr2web.save",
  "version": 1,
  "createdAt": "…",
  "updatedAt": "…",
  "profile": { "name": "Rookie", "characterId": null, "carId": null },
  "adventure": {
    "started": true,
    "currentWorld": "sandy-bay",
    "goldBricks": 0,
    "unlockedWorlds": ["sandy-bay"],
    "completedRaces": []
  },
  "settings": { "musicVolume": 0.7, "sfxVolume": 0.8, "catchUp": true },
  "bestTimes": {}
}
```

Unknown fields are dropped, out-of-range values are clamped, and saves from a
newer `version` are rejected.

## Repository layout

```
tools/
  extract-gtc.mjs      GTC/ATD archive extractor (port of UNGTC, GPL-3.0)
  build-assets.mjs     extracted data -> runtime world, terrain, models, textures
  inspect-formats.mjs  read-only format recon / mesh + texture export
  lib/                 TDF, MIP, MDL2/GEO1, WRL and PNG helpers
docs/
  formats.md           confirmed binary layouts (GTC, MIP, TDF, MDL2, WRL)
src/
  app.ts               screens, navigation, save + race flows
  engine/              garage turntable and Sandy Bay race scene
  save/                schema, storage, import/export, tests
  style.css            UI theme
game-data/             your game files (gitignored)
public/game/           generated assets (gitignored)
```

## Asset licensing

`tools/extract-gtc.mjs` is a JavaScript port of
[UNGTC](https://github.com/JrMasterModelBuilder/UNGTC) by JrMasterModelBuilder and
is licensed under **GPL-3.0**; see `tools/LICENSE-UNGTC.txt`. Keep it isolated from
the application code if you relicense the rest of the project.

LEGO Racers 2 and all game assets are © LEGO Media / Attention To Detail. This
project is a non-commercial fan work and ships no game data.
