# LEGO Racers 2 asset formats — recon notes

Working notes from Phase A (format reconnaissance). Everything below was verified
against the retail PC data in `game-data/` with `tools/inspect-formats.mjs`.
Values are little-endian. Offsets are byte offsets from the start of the structure
unless stated otherwise.

Status: **TDF, MIP, WRL and MDL2/GEO1 are decoded far enough to build a renderer.**
Remaining unknowns are listed at the end.

---

## 1. GTC archive

`GAMEDATA.GTC` is a block archive read through `COMPRESS.INF` (version 1, 20-byte
entries). The index is 2,187 blocks of 128 KiB. `FILELIST.INF` names the entries.
`tools/extract-gtc.mjs` (GPL-3.0 port of UNGTC) unpacks all **5,767 files**
(**273 MiB**) into `game-data/extracted/`.

The extracted tree preserves the original `GAME DATA\...` directory names, which
are also the paths embedded in world and model files.

---

## 2. MIP textures

Magic `AIF1`. A texture file is a small header followed by an `AIF1` chunk and a
mip chain.

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | char[4] | `AIF1` (first chunk marker) |
| +4 | u32 | mip count |
| +8 | u32 | `1` if a palette follows, else `0` |
| +12 | u16 | width (of mip 0) |
| +14 | u16 | height (of mip 0) |
| +16 | u16 | bits per pixel: 8, 24 or 32 |
| +18 | u16 | unknown / flags |
| +20 | — | palette (256 × BGRA) if `hasPalette`, then pixel data |

Notes:

- `AIF1` is located by searching for the marker; the 18-byte header is directly
  before it (width at file +12, height at +14, bpp at +16).
- Pixel rows are stored **bottom-up**. Flip vertically when decoding.
- 8-bit pixels are indices into the 256-entry BGRA palette. 24-bit is BGR.
- The mip chain is the full `mipCount` sequence, each level half the previous
  size (min 1).
- Verified exact on `TEXTURE1.MIP`, `HEIGHTMAP OLD.MIP`, `TERRAIN LAYERS.MIP`,
  `TERRAINMIPPED.MIP`, `LAKEBED.MIP` and `TEXTURE5.MIP`.

Output: `node tools/inspect-formats.mjs mip-png <in.MIP> <out.png>`.

---

## 3. TDF terrain (`TERRDATA.TDF`)

Magic `TDF1`. The file describes a heightfield split into a 32 × 32 grid of tiles,
with 4 terrain LODs.

### Header (32 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | char[4] | `TDF1` |
| +4 | u32 | texture layer count (Sandy: **11**) |
| +8 | u32 | terrain width in points (513) |
| +12 | u32 | terrain depth in points (513) |
| +16 | f32 | height scale (Sandy: `0.0155649148`) |
| +20 | u32 | allocated LOD levels (4) |
| +24 | u32 | mip levels (4) |
| +28 | u32 | allocated mip-edge levels (3) |

`+4` is **not** a version number. Treat `TDF1` as versionless.

### Sections

With `stepX = width / 32`, `stepY = depth / 32`:

1. **LOD point blocks** — one per LOD. LOD0 is `17 × 17` points per tile, then
   each LOD halves the point count (`9 × 9`, `5 × 5`, `3 × 3`). Each point is
   8 bytes and all 1,024 tiles are stored contiguously.
2. **Edge stitching blocks** — one per LOD boundary, `(w + h) × 2` u16 per tile.
3. **Grid info** — 288 bytes per tile, 32 × 32 tiles.
4. **Unknown A** — 4,096 bytes (Sandy). Purpose unknown (possibly editor data).
5. **Unknown B** — remainder (204,800 bytes on Sandy). Purpose unknown.

For Sandy the sections sum **exactly** to the 4,067,360-byte file.

### Terrain point (8 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | u16 | height (`worldY = height * heightScale`) |
| +2 | i8 | normal X |
| +3 | i8 | normal Y |
| +4 | i8 | normal Z |
| +5 | u8 | flags: bit0 Hollowed, bit7 InvisiblePoly |
| +6 | u16 | layer alphas, 4 × 4-bit (one nibble per texture layer) |

- Tile order: `tile = tileX * 32 + tileY`.
- Point order inside a tile: row-major, stride `LODwidth`.
- Grid info starts the tile's point coordinates; for Sandy the tile origin is
  the first two `i16` values at grid-info +12 / +14.
- World mapping: `worldX = (gridX - 256) * 2`, `worldZ = (gridZ - 256) * 2`.
  TDF grid 513 × 513 therefore spans 1024 × 1024 world units centred on 0.

### Terrain placement

The `cLegoTerrain` world object stores a position of roughly `(0, -108.3684, 0)`.
Terrain samples use `worldY = height * 0.85 - 108.3683853`; with `scaleX`/`scaleZ`
of 2.0 this matches the placed start positions, buildings and AI nodes within a
few units across the whole island.

Output: `node tools/inspect-formats.mjs tdf <file>` for a summary,
`tdf-hm <file> <out.png>` for a heightmap, and
`tdf-probe <file> <x> <z>` for point samples.

---

## 4. MDL2 models (`*.MD2`)

`*.MD2` files in LEGO Racers 2 start with `MDL2` — **not** Quake II `MD2`.
The model is a header followed by chunks:

```
MDL2
  u32 headerBodySize
  ...model header (see below)...
  chunk stream: "P2G0", "OBB_FILE_PS2", "GEO1", "COLD", ...
```

Each chunk is `char name[4]` + `u32 bodySize` + body. The stream is terminated by
a zero tag or the end of the file.

### Model header (after the 4-byte magic)

| Offset | Type | Meaning |
| --- | --- | --- |
| +4 | u32 | header body size (chunks begin at `8 + size`) |
| +8 | f32[3] | inertia |
| +20 | f32 | bounding radius |
| +24 | u32 | distance fade flags |
| +28 | u32 | has bounding box (usually 1) |
| +32 | f32[10] | bounding box: min[3], max[3], centre[3], rotationY |
| +72 | u32 | use unique materials |
| +76 | u32 | use unique textures |
| +80 | u32 | use generic geometry |
| +84 | u32 | vertex-buffer flags |
| +88 | — | 48 unknown bytes |
| +136 | u32 | bitmap (texture) count |
| ... | 256-byte path + u32 type + u32 index per bitmap |
| ... | u32 material count, then 88 bytes per material |

Material entry (88 bytes): ambient/diffuse/specular/emissive RGBA (16 bytes each),
shine, alpha, alpha type, bitfield, then 8-byte animation name.

The bounding-box centre is already baked into the vertex positions; do **not**
add it again. Place a model with `worldVertex = objectPosition + rotateY(localVertex, yaw)`
and `yaw = atan2(forward.x, forward.z)` from the object's forward vector.
This also explains `road new_all.MD2`, whose vertices are already in world
coordinates while its object position is `(0, 0, 0)`.

### GEO1 chunk

```
u32 detailLevelCount
  per detail level:
    u32 type
    f32 maxEdgeLength
    u32 renderGroupCount
    8 unknown bytes
    per render group: (see below)
```

Render group header:

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | u16 | polygon (triangle) count |
| +2 | u16 | vertex count |
| +4 | u16 | material index |
| +6 | u16 | effects |
| +8 | 8 bytes | effect mask / render ref / effects / custom / coordinates |
| +16 | 4 × 8 bytes | blend slots (effect, texture index, coordinate, tiling) |
| +48 | u32 | vertex offset: position |
| +52 | u32 | vertex offset: normal |
| +56 | u32 | vertex offset: colour |
| +60 | u32 | vertex offset: texcoord |
| +64 | u32 | vertex stride |
| +68 | u32 | texcoord set count |
| +72 | u16 | vertex flags |
| +74 | u16 | vertex count |
| +76 | u16 | managed buffer |
| +78 | u16 | current vertex |
| +80 | — | vertex data (`vertexCount × stride`) |
| ... | u32 x3 | fill-selectable, fill type, fill index count |
| ... | — | indices |

The render-group header is 100 bytes; vertex data starts at `group + 100`.
Vertex positions/normals are stored in raw `(x, y, z)` file order (no swizzle).
Positions sit at stride offset 0, normals at +12 and UVs at +24.
`fill type 0` is a triangle list (`u16 × 3` per triangle); `fill type 1` is a
triangle strip.

Verified on `CHASSIS BEACH BUG.MD2` (6 static groups) and
`ROAD NEW_ALL.MD2` (5 groups, 2,3k vertices).

Output: `node tools/inspect-formats.mjs md2 <file>` for a summary and
`md2-obj <file> <out.obj>` for a quick mesh export.

---

## 5. WRL worlds (`*.WRL`)

World files start with `RC2W` + `u32 11`, then a flat list of `OBMG` objects.
Every object has a fixed 36-byte header followed by a class-specific body.

### Common object header

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | char[4] | `OBMG` |
| +4 | char[24] | class name, null-padded (`cGeneralStatic`, `cCheckPoint`, …) |
| +28 | u32 | flags |
| +32 | u32 | `dataSize` — number of bytes after +36 |
| +36 | u32 | object/template id (low bits) + flags (high bits) |
| +40 | char[32] | instance name |
| +72 | — | class body of `dataSize - 36` bytes |

`objectEnd = objectStart + 36 + dataSize`, which reproduces all 1,967 objects in
`SANDY.WRL` exactly.

### Verified class bodies

These layouts were cross-checked against the placed geometry; more classes exist
(`cSea`, `cSkyBox`, `Sound`, …) and still need field-level decoding.

#### Spawn points — `cRaceStartPos`, `cFoyerStartPos`, `cMiniFig`, `cCinematicCamera` (48 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | 16 bytes | reserved (zero) |
| +16 | f32[3] | world position |
| +28 | f32 | reserved (0) |
| +32 | f32[3] | forward direction (unit XZ vector) |
| +44 | u32 | 1 |

#### Static scenery — `cGeneralStatic` (184 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | 16 bytes | reserved |
| +16 | f32[3] | world position |
| +32 | f32[3] | forward direction (unit vector) |
| +44 | f32 | 0.8 (scale?) |
| +48 | f32 | 0.8 (scale?) |
| +52 | u32 | layer / surface id |
| +56 | char[128] | model path (`game data\...\*.MD2`) |

The road is a `cGeneralStatic` with model `game data\Sandy Island\Objects\Models\
road new_all.MD2` and position `(0, 0, 0)`; its placement comes from the model
pivot described above.

#### Animated scenery — `cGeneralMobile` (204 bytes)

Same position/orientation prefix as `cGeneralStatic`, plus four animation floats,
with the model path at **+72** instead of +56.

#### Checkpoints — `cCheckPoint` (376 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | char[16] | supervisor name tail, e.g. `visor Track 4` |
| +16 | f32[3] | world position |
| +28 | f32 | unknown |
| +32 | f32[3] | normal (unit) |
| +44 | f32 | 0.8 |
| +48 | f32 | 0.8 |
| +52 | u32 | 2 |
| +56 | char[128] | model path (`...\CP_medium.MD2`) |
| +184 | — | trigger/size parameters |
| +224 | f32[16] | 4 × 4 trigger transform |
| +320 | f32[4] | bounds (382.0 = max terrain height on Sandy) |

#### AI navigation — `cAIQuad` (116 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | char[16] | supervisor name tail |
| +16 | f32[12] | four corners, `vec3` each |
| +64 | f32[3] | quad centre |
| +76 | u32 | index |
| +80 | u32 | next index |

These 221 quads form the AI driveable surface for the track.

#### AI sections — `cAISection` (380 bytes)

Header (92 bytes): `char[16]` supervisor tail, `u32` start, `u32` end, padding,
`f32` section length at +88. Then **8 nodes** of 36 bytes:

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | f32[3] | node position |
| +12 | f32[3] | node normal (unit) |
| +24 | f32 | left width |
| +28 | f32 | right width |
| +32 | u32 | tag / next reference |

#### Racing line — `cSpline` (variable, 32 + 32 × pointCount bytes)

Powered by this header:

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | 16 bytes | reserved |
| +16 | u32 | 1 (spline type) |
| +20 | u32 | point count |
| +24 | u32 | 10 |
| +28 | f32 | 1.2 |

Then one 32-byte point per entry:

| Offset | Type | Meaning |
| --- | --- | --- |
| +0 | f32[3] | position |
| +12 | f32 | unknown (near 0) |
| +16 | f32 | normal X |
| +20 | f32 | normal Z |
| +24 | u32 | 2000 (`0x7d0`) |
| +28 | u32 | 0 |

Sizes seen: 2, 3, 4 and 22 point splines (payload 96/128/160/736 bytes). The
main track spline is the 22-point one.

#### Terrain — `cLegoTerrain` (320 bytes)

| Offset | Type | Meaning |
| --- | --- | --- |
| +16 | f32[3] | terrain offset — `(0, -108.3684, 0)` on Sandy |
| +32 | f32[3] | orientation |
| +44 | f32[2] | 0.5, 0.5 |
| +56 | char[128] | terrain directory (`game data\Editor Gen\Terrain\
sandy island`) |
| +184 | f32 | 2.0 |
| +188 | f32 | 0.85 |
| +192 | f32 | 2.0 |
| +196 | u32 | 32 |
| +200 | u32 | 32 |
| +208 | f32 | 2.0 |
| +212 | f32 | 2.0 |
| +256 | u32[11] | texture layer indices 16..26 |

The 11 layer indices match the TDF `textureLayerCount`.

---

## 6. Units and coordinates

- World units are metres-ish; the Sandy terrain is 513 × 513 points.
- The engine is Y-up, and model vertices are already Y-up in raw file order.
- Terrain `worldY = height * 0.85 - 108.3683853`.
- Model placement = `objectPosition + rotateY(localVertex, yaw)`; the model
  bounding-box centre is already included in the vertex data.
- Start points and AI nodes sit at world Y ≈ 88–114; high ground reaches ≈ 274.

---

## 7. Tooling

```bash
# structure / header summaries
node tools/inspect-formats.mjs wrl-parse   <file.WRL> [className]
node tools/inspect-formats.mjs tdf         <file.TDF>
node tools/inspect-formats.mjs mip         <file.MIP>
node tools/inspect-formats.mjs md2         <file.MD2>

# visual / mesh exports
node tools/inspect-formats.mjs tdf-hm      <file.TDF> <out.png>
node tools/inspect-formats.mjs tdf-png     <file.TDF> <out.png> <offset> <w> <h> <stride> <bpp>
node tools/inspect-formats.mjs mip-png     <file.MIP> <out.png>
node tools/inspect-formats.mjs md2-obj     <file.MD2> <out.obj>
node tools/inspect-formats.mjs tdf-probe   <file.TDF> <x> <z>
```

The tool is read-only; converted runtime assets will be produced by
`tools/build-assets.mjs` in Phase B.

---

## 8. Open questions

- `TDF` unknown sections A/B and edge-stitch data are not needed for a first
  renderer but should be decoded for seamless LOD transitions.
- `WRL` `+36` object id / flag word and the `bodyId` high bits.
- `cCheckPoint` trigger matrix and bounds (enough position/normal data exists to
  build race logic without them).
- `cSpline` point field at +24 (constant `2000`) — possibly a fixed-point width
  or handle length.
- `COLD` chunk (collision), `.BSA`/`.BSB` character animation, and the
  `P2G0`/`OBB_FILE_PS2` model chunks are deferred.
- Terrain XZ orientation and the exact 256-point offset must be confirmed against
  the road mesh before terrain and road are drawn together.
