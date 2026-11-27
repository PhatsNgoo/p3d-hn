# P3D HN – 3D project viewer

Real-time web viewer for a villa / shophouse district (three.js), built from a Blender scene.

![Aerial](docs/01_aerial.jpg)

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
- **Camera tour** (~2 min loop): orbit around the plaza, low flight along the villa street, round the shophouse corner, back to the start. Any touch/drag pauses it; it resumes after 25 s idle.
- **Lighting matched to the Cycles stills**: afternoon sun (heading 232°, elevation 38°), physical sky + environment map, AgX tone mapping, distance haze.
- **Baked lighting** (`q=low`, mobile): sun shadows + ambient occlusion baked in Cycles into `web/assets/tex/bake_ground.jpg` (4096 px over 470 × 370 m); houses carry baked AO in their vertex colours. No shadow-map passes → ~9× fewer draw calls than realtime shadows.
- **Instancing**: one draw call per house type / LOD / material (140 houses, 3 LODs chosen per house on the CPU), instanced trees, bushes, lamps and cars.

| Same view, Apple M4 | Draw calls | Frame time |
|---|---|---|
| Realtime (`q=high`) | 2 768 | 7.6 ms |
| Baked (`q=low`) | 312 | 1.1 ms |

## Files
- `web/index.html`, `web/main.js` – viewer
- `web/assets/context.glb` – city, roads, landscape (Draco, 20-bit positions)
- `web/assets/houses_lod.glb` + `houses_instances.json` – 7 house types × 3 LODs and their placements
- `web/assets/trees_cars.glb` + `vegetation_cars.json` – vegetation, lamps, cars and their placements
- `web/assets/tex/` – PBR textures and the baked ground lightmap
- `docs/` – Cycles renders

three.js and the Draco decoder are loaded from the jsDelivr CDN.

## Renders (Blender Cycles)
| | |
|---|---|
| ![Villa](docs/02_villa.jpg) | ![Street](docs/03_street_eyelevel.jpg) |
| ![Plaza](docs/04_plaza.jpg) | ![Shophouse](docs/05_shophouse.jpg) |
