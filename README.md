# P3D HN – 3D project viewer

Real-time web viewer (three.js) for **The President Park** master plan, built from a Blender scene.

![Aerial](docs/mp_01_aerial.jpg)

## Master plan content
- 149 homes placed lot by lot from the master plan (0.3 m/px scale): 37 detached villas, 20 duplex pairs, 5 large-lot villas,
  2 President villas (05A1), 65 adjacent shophouses in rows LK1 / LK2 / LK3.
- Amenities: (1) kindergarten with playground, (2) Heritage Club, (3) The President Square, (4) Light Garden with domed gazebo,
  (5) Rose Walk, (6) Tai Chi space, (7) Sunshine Walk pergolas, (8) Harmony Water Art fountain, (9) Luminous Art Stage,
  (P) smart parking ramp; park, entrance gates, roundabout.

## Run locally
```bash
python3 -m http.server 5173 --directory web
```
Open http://localhost:5173 (from another device on the same network: `http://<your-LAN-IP>:5173`).

| URL option | Effect |
|---|---|
| `?mode=desktop` | force desktop |
| `?mobile` | force mobile (lighter LODs, half the trees) |
| `?q=high` | realtime lighting: cascaded shadow maps + GTAO |
| `?q=low` | baked lighting (default on mobile) |

## Features
- **Camera tour** (~2 min loop): dive into Ngoc Lan street within ~4 s, down the street west of the plaza, along Hoa Sua Trang, round the LK1 shophouse corner, climb past the plaza, back to the start. Any touch/drag pauses it; it resumes after 25 s idle.
- **Lighting matched to the Cycles stills**: afternoon sun (heading 232°, elevation 38°), physical sky + environment map, AgX tone mapping, distance haze.
- **Baked lighting** (`q=low`, mobile): sun shadows + ambient occlusion baked in Cycles into `web/assets/tex/bake_ground.jpg` (4096 px over 470 × 370 m); houses carry baked AO in their vertex colours. No shadow-map passes → ~9× fewer draw calls than realtime shadows.
- **Instancing**: one draw call per house type / LOD / material (140 houses, 3 LODs chosen per house on the CPU), instanced trees, bushes, lamps and cars.

| Same view, Apple M4 | Draw calls | Frame time |
|---|---|---|
| Realtime (`q=high`) | 2 768 | 7.6 ms |
| Baked (`q=low`) | 312 | 1.1 ms |

## Download size
| | Desktop | Mobile |
|---|---|---|
| First load | ~11 MB | ~5.5 MB |

Draco with per-file quantisation (19-bit positions for the km-wide context, 15-bit for house/tree templates, 8-bit normals),
WebP textures (512 px tiling normal maps), a LOD1/LOD2-only house file and a half-size lightmap on mobile.

## Files
- `web/index.html`, `web/main.js` – viewer
- `web/assets/context.glb` – city, roads, landscape (Draco, 20-bit positions)
- `web/assets/houses_lod.glb` (desktop, LOD0-2) / `houses_lod_m.glb` (mobile, LOD1-2) + `houses_instances.json` – house types and placements
- `web/assets/trees_cars.glb` + `vegetation_cars.json` – vegetation, lamps, cars and their placements
- `web/assets/tex/` – PBR textures and the baked ground lightmap
- `docs/` – Cycles renders

three.js and the Draco decoder are loaded from the jsDelivr CDN.

## Renders (Blender Cycles)
| | |
|---|---|
| ![Plaza](docs/mp_02_plaza.jpg) | ![Ngoc Lan street](docs/mp_03_ngoc_lan_street.jpg) |

Earlier concept (before the master plan):
| | |
|---|---|
| ![Villa](docs/02_villa.jpg) | ![Street](docs/03_street_eyelevel.jpg) |
| ![Plaza](docs/04_plaza.jpg) | ![Shophouse](docs/05_shophouse.jpg) |
