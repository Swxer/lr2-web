# LEGO Racers 2 · Web

A fan-made browser port of **LEGO Racers 2** (2001), built with TypeScript, Vite and
Three.js. The game reads assets from your own copy of the original PC release; no
copyrighted game data is distributed with this repository.

## Status

| Area | State |
| --- | --- |
| GTC archive extraction | ✅ `npm run assets` unpacks all 5,767 files |
| Asset catalog | ✅ `public/game/manifest.json` |
| Save system | ✅ local autosave, download, import, versioned JSON |
| App shell | ✅ title + garage screens |
| Sandy Bay track loader | 🚧 next milestone |
| Race physics / AI | 🚧 next milestone |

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

   This writes `game-data/extracted/` and `public/game/manifest.json`. Both are
   gitignored.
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
  build-assets.mjs     asset catalog + (future) format conversion
src/
  app.ts               screens, navigation, save flows
  engine/              Three.js scene helpers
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
