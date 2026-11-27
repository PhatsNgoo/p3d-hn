// P3D HN viewer – realistic real-time version with an automatic camera tour.
// Lighting matches the Cycles stills: afternoon sun (heading 232°, elevation 38°, warm), sky fill, distance haze.
// context.glb + houses_lod.glb (per-house LOD on instanced meshes) + trees_cars.glb (trees, bushes, lamps, cars).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { CSM } from 'three/addons/csm/CSM.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const ASSETS = './assets/';
const TEX = ASSETS + 'tex/';
const VER = '?v=16';   // bump after every export so browsers never mix cached and new assets
const params = new URLSearchParams(location.search);
const MOBILE = params.has('mobile') || (params.get('mode') !== 'desktop' && matchMedia('(pointer: coarse)').matches);
let HIGH = params.get('q') ? params.get('q') === 'high' : !MOBILE;
// BAKED = mobile / low quality: no realtime shadow maps, no GTAO. Sun shadows + ground AO come from a lightmap
// baked in Cycles (bake_ground.jpg), houses carry Cycles-baked AO in their vertex colours (used in both modes).
const BAKED = !HIGH;

// ---------- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
// Phones have 2-3x screens: rendering at 1x was the main source of jaggies. Baked mode is cheap enough for 2x.
const PIXEL_RATIO = Math.min(devicePixelRatio, HIGH ? 1.75 : (MOBILE ? 2 : 1.5));
renderer.setPixelRatio(PIXEL_RATIO);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.0;   // calibrated against the Cycles still (same camera)
renderer.shadowMap.enabled = !BAKED;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.info.autoReset = false;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const HAZE = new THREE.Color().setRGB(0.70, 0.76, 0.84, THREE.LinearSRGBColorSpace);   // same haze tint as the Cycles mist
scene.fog = new THREE.Fog(HAZE, 320, 1900);

const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 1.0, 6000);   // near 1 m: 2x more depth precision than 0.5
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minPolarAngle = Math.PI * 0.08;
controls.maxPolarAngle = Math.PI * 0.46;
controls.minDistance = 15;
controls.maxDistance = 420;
controls.screenSpacePanning = false;

// Villa district bounds in viewer coordinates (glTF Y-up: x = Blender x, z = -Blender y).
const FOCUS = { minX: -165, maxX: 175, minZ: -60, maxZ: 165, maxY: 40 };
const PRESETS = {   // The President Park master plan
  overview: { pos: [-175, 175, 330], target: [-15, 0, 45] },
  plaza:    { pos: [-95, 38, 128],   target: [-40, 3, 66] },
  shop:     { pos: [-188, 16, 62],   target: [-142, 8, 18] },
  villa:    { pos: [25, 11, 18],     target: [-40, 4, 11] },
};

// ---------- sky, sun, environment  (Blender: heading 232°, elevation 38°, colour 1.0 / 0.835 / 0.619)
const SUN_DIR = new THREE.Vector3(-0.621, 0.616, 0.485).normalize();
const sky = new Sky();
sky.scale.setScalar(20000);
const SKY_U = { turbidity: 4.5, rayleigh: 1.25, mieCoefficient: 0.005, mieDirectionalG: 0.8 };
for (const [k, v] of Object.entries(SKY_U)) sky.material.uniforms[k].value = v;
sky.material.uniforms.sunPosition.value.copy(SUN_DIR);
scene.add(sky);

const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envSky = new Sky(); envSky.scale.setScalar(1000);
for (const [k, v] of Object.entries(SKY_U)) envSky.material.uniforms[k].value = v;
envSky.material.uniforms.sunPosition.value.copy(SUN_DIR);
envScene.add(envSky);
const envGround = new THREE.Mesh(new THREE.CircleGeometry(900, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x59604c }));
envGround.position.y = -2; envScene.add(envGround);
scene.environment = pmrem.fromScene(envScene, 0.02).texture;
scene.environmentIntensity = 0.2;     // sky fill kept low: shadows as deep as in Cycles

// Sun = Cascaded Shadow Maps: 4 shadow maps split along the view distance. The first cascade covers only the
// first few tens of metres (sharp contact shadows), the last reaches 900 m, cascades blend (fade) into each other
// so there is no visible edge where shadows stop.
const SUN_COLOR = new THREE.Color().setRGB(1.0, 0.80, 0.56, THREE.LinearSRGBColorSpace);
let csm = null;
if (!BAKED) {
  csm = new CSM({
    camera, parent: scene, cascades: 4, maxFar: 900, mode: 'practical',
    shadowMapSize: 2048, lightDirection: SUN_DIR.clone().negate(), lightIntensity: 4.0,
    lightNear: 1, lightFar: 3000, lightMargin: 250, shadowBias: -0.00008,
  });
  csm.fade = true;
  csm.lights.forEach((l) => { l.color.copy(SUN_COLOR); l.shadow.normalBias = 0.25; l.shadow.radius = 2; });
} else {
  const sun = new THREE.DirectionalLight(SUN_COLOR, 4.0);   // no shadow map: shadows are baked
  sun.position.copy(SUN_DIR).multiplyScalar(100);
  scene.add(sun);
}
const hemi = new THREE.HemisphereLight(0xf0e4d2, 0x6f6552, 0.14);   // warm bounce, like Cycles GI off cream walls
scene.add(hemi);
const csmReady = new WeakSet();
function csmMaterial(m) {            // CSM replaces onBeforeCompile; keep our own shader edits running before it
  if (!csm || !m || csmReady.has(m)) return;
  const own = m.onBeforeCompile;
  csm.setupMaterial(m);
  const csmHook = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => { if (own && own !== THREE.Material.prototype.onBeforeCompile) own(s, r); csmHook(s, r); };
  const key = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : () => '';
  m.customProgramCacheKey = () => key() + '|csm';
  csmReady.add(m);
  m.needsUpdate = true;
}
function updateSun() { if (csm) csm.update(); }

// ---------- baked lighting
// Ground lightmap: R = sun shadow, G = ambient occlusion, covering Blender x -175..295, y -185..185 (viewer z = -y).
const BAKE_RECT = new THREE.Vector4(-175, 470, -185, 370);   // x0, width, y0, height
const bakeUniforms = { bakeMap: { value: null }, bakeRect: { value: BAKE_RECT } };
{
  new THREE.TextureLoader().load(TEX + 'bake_ground.webp' + VER, (t) => {
    t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; bakeUniforms.bakeMap.value = t;
  });
}
const WORLD_POS_VS = `
  vec4 bkW = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    bkW = instanceMatrix * bkW;
  #endif
  vBakePos = (modelMatrix * bkW).xyz;`;
// Baked sun visibility is applied to the sun (direct) term only, AO to the sky/ambient (indirect) term only.
//  kind 'ground': full lightmap on paving, roads, grass.
//  kind 'object': houses, cars, lamps, bushes, trees. They stand in the same shadows as the ground under them,
//  so they read the lightmap at their own x/z. The effect fades out with height (0.6 m to fadeTop), because a high
//  point on a wall or a canopy can see the sun even when the ground below it is in shade.
// B channel = warm light pools of the street lamps (Cycles direct-light bake), added in both lighting modes.
const LAMP_POOL = `reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.0, 0.72, 0.42) * lampB * 1.6;`;
function addGroundBake(m, kind = 'ground', fadeTop = 4.5) {
  if (m.userData.bake) return;
  if (!BAKED && kind !== 'ground') return;
  m.userData.bake = kind;
  const own = m.onBeforeCompile;
  const body = !BAKED ? LAMP_POOL : kind === 'ground'
    ? `reflectedLight.directDiffuse *= bk.r; reflectedLight.directSpecular *= bk.r;
       reflectedLight.indirectDiffuse *= mix(1.0, bk.g, 0.85);` + LAMP_POOL
    : `float hf = 1.0 - smoothstep(0.6, ${fadeTop.toFixed(1)}, vBakePos.y);
       float sv = mix(1.0, bk.r, hf);
       reflectedLight.directDiffuse *= sv; reflectedLight.directSpecular *= sv;
       reflectedLight.indirectDiffuse *= mix(1.0, bk.g, 0.6 * hf);`;
  m.onBeforeCompile = (s, r) => {
    if (own && own !== THREE.Material.prototype.onBeforeCompile) own(s, r);
    Object.assign(s.uniforms, bakeUniforms);
    s.vertexShader = 'varying vec3 vBakePos;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>' + WORLD_POS_VS);
    s.fragmentShader = 'uniform sampler2D bakeMap; uniform vec4 bakeRect; varying vec3 vBakePos;\n' + s.fragmentShader.replace(
      '#include <lights_fragment_end>', `#include <lights_fragment_end>
      vec2 bkUV = vec2((vBakePos.x - bakeRect.x) / bakeRect.y, (-vBakePos.z - bakeRect.z) / bakeRect.w);
      if (all(greaterThan(bkUV, vec2(0.0))) && all(lessThan(bkUV, vec2(1.0)))) {
        vec3 bk3 = texture2D(bakeMap, bkUV).rgb; vec2 bk = bk3.rg; float lampB = bk3.b;
        if (bk.g < 0.04) { bk = vec2(1.0); lampB = 0.0; }   // texel was inside a raised surface (plaza deck, footprints): no data
        ${body}
      }`);
  };
  const key = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => key() + '|bake-' + kind;
  m.needsUpdate = true;
}
function addVertexAO(m) {        // Cycles AO stored in COLOR_0: darkens ambient light in creases (not the albedo)
  if (m.userData.vao) return;
  m.userData.vao = true;
  m.vertexColors = false;
  const own = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => {
    if (own && own !== THREE.Material.prototype.onBeforeCompile) own(s, r);
    s.vertexShader = 'attribute vec3 color;\nvarying float vAO;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vAO = color.r;');
    s.fragmentShader = 'varying float vAO;\n' + s.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      reflectedLight.indirectDiffuse *= vAO;
      reflectedLight.indirectSpecular *= mix(1.0, vAO, 0.6);`);   // AO never blocks the sun itself
  };
  const key = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => key() + '|vao';
  m.needsUpdate = true;
}

// ---------- post-processing
// 4x MSAA on the scene render target (WebGL2): geometric edges + alpha-to-coverage on leaves. Tile-based phone
// GPUs resolve MSAA almost for free. SMAA is only added on desktop on top of it.
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth * PIXEL_RATIO, innerHeight * PIXEL_RATIO,
  { samples: 4, type: THREE.HalfFloatType }));
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
gtao.updateGtaoMaterial({ radius: 2.2, distanceExponent: 1.2, thickness: 3, scale: 1.2, samples: 12 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
gtao.blendIntensity = 0.85;
composer.addPass(gtao);
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.3, 0.35, 3.0);   // only emissive lamps exceed 3.0   // glow of lanterns / shop windows
composer.addPass(bloom);
composer.addPass(new OutputPass());
// Final grade in display space, matched to the Cycles stills (AgX Medium High Contrast look):
// contrast around mid-grey, saturation, white balance.
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, contrast: { value: 1.07 }, saturation: { value: 1.38 }, tint: { value: new THREE.Vector3(1.04, 1.0, 0.94) }, lift: { value: 0.0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float contrast, saturation, lift; uniform vec3 tint; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv); vec3 col = c.rgb * tint;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722)); col = mix(vec3(l), col, saturation);
      col = (col - 0.5) * contrast + 0.5 + lift;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a); }`,
});
composer.addPass(grade);
if (!MOBILE) composer.addPass(new SMAAPass(innerWidth * PIXEL_RATIO, innerHeight * PIXEL_RATIO));
function applyQuality() {
  gtao.enabled = !BAKED;
  renderer.setPixelRatio(PIXEL_RATIO); composer.setPixelRatio(PIXEL_RATIO);
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  treeChunks.forEach((ch) => { ch.state = null; });
  updateTreeLOD();
  document.getElementById('qBtn').textContent = HIGH ? 'Ánh sáng: Realtime' : 'Ánh sáng: Baked';
}

// ---------- textures + PBR material upgrade (by glTF material name)
const texLoader = new THREE.TextureLoader();
const texCache = {};
function tex(file, tileX, tileY = tileX, srgb = true) {
  if (!texCache[file]) {
    const t = texLoader.load(TEX + file);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    texCache[file] = t;
  }
  const t = texCache[file].clone();          // same image, own repeat
  t.repeat.set(1 / tileX, 1 / tileY);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}
const plaster = (tile, rough = 0.88) => ({ map: ['plaster.webp', tile], normal: ['plaster_n.webp', tile, 0.35], roughness: rough });
const MATS = {
  Wall_Cream: plaster(3), Wall_White: plaster(3), Trim_White: plaster(2, 0.7), Concrete: plaster(3), Podium_Pink: plaster(3),
  Roof_Tile_Black: { map: ['roof_tile.webp', 2.2], normal: ['roof_tile_n.webp', 2.2, 0.8], roughness: 0.72, white: true, env: 0.45 },
  Roof_Slate: { map: ['roof_tile.webp', 2.2], normal: ['roof_tile_n.webp', 2.2, 0.6], roughness: 0.65, white: true, env: 0.5 },
  Roof_Dark: { map: ['asphalt.webp', 4], roughness: 0.85 },
  Roof_Red: { normal: ['roof_tile_n.webp', 2.2, 0.6], roughness: 0.75 },
  Asphalt: { map: ['asphalt.webp', 6], normal: ['asphalt_n.webp', 6, 0.5], roughness: 0.9, white: true },
  Grass: { map: ['grass.webp', 9], normal: ['grass_n.webp', 9, 0.6], roughness: 0.95, white: true },
  Grass_Dark: { map: ['grass.webp', 9], normal: ['grass_n.webp', 9, 0.6], roughness: 0.95, white: true },
  Ground_Urban: { map: ['grass.webp', 30], roughness: 0.95 },
  Sidewalk: { map: ['pavers.webp', 2], normal: ['pavers_n.webp', 2, 0.6], roughness: 0.85, white: true },
  Paving_Plaza: { map: ['pavers.webp', 3.2], normal: ['pavers_n.webp', 3.2, 0.6], roughness: 0.8 },
  Granite_Black: { map: ['granite_black.webp', 0.6], roughness: 0.25, white: true },
  Marble_Dark: { map: ['marble_dark.webp', 0.9], roughness: 0.12, white: true },
  Marble_Cream: { map: ['marble_cream.webp', 1.2], roughness: 0.18, white: true },
  Stone_Split: { map: ['stone_split_gray.webp', 1.2], normal: ['pavers_n.webp', 1.2, 0.8], roughness: 0.85, white: true },
  Wood_Door: { map: ['wood_mahogany.webp', 1.0], roughness: 0.4, white: true },
  Lamp_Gold: { map: ['metal_gold.webp', 0.3], roughness: 0.3, metalness: 1, white: true },
  Gold_Trim: { roughness: 0.28, metalness: 1 },
  Bldg_Beige: { map: ['facade.webp', 3.6, 6.6], rough: ['facade_rough.webp', 3.6, 6.6], roughness: 1, metalness: 0.15 },
  Bldg_Gray: { map: ['facade.webp', 3.6, 6.6], rough: ['facade_rough.webp', 3.6, 6.6], roughness: 1, metalness: 0.15 },
  Bldg_Haze: { map: ['facade.webp', 3.6, 6.6], roughness: 0.8 },
  Glass_Tower: { roughness: 0.05, metalness: 0.6, env: 1.6 },
  Glass_Blue: { roughness: 0.05, metalness: 0.7, env: 1.6 },
  Frame_Bronze: { roughness: 0.35, metalness: 0.85 },
  Metal_Dark: { roughness: 0.4, metalness: 0.8 },
  Water: { normal: ['water_n.webp', 10, 0.35], roughness: 0.04, metalness: 0.1, color: 0x1f3b40, env: 1.4 },
  Tree_A: { roughness: 1, color: 0x22381a },
  Glass_Shop: { emissiveIntensity: 1.2 },
  Lantern_Light: { emissiveIntensity: 9.0 },
  Limestone: plaster(2, 0.62),
  Zinc_Roof: { roughness: 0.45, metalness: 0.6, env: 0.6 },
  Awning_Beige: { roughness: 0.9 }, Awning_Dark: { roughness: 0.85 },
};

// Window glass with a fake interior (as in the Cycles stills): per-window curtains / dark rooms / a few lit rooms
// under a clear-coat reflection. Cells are in world space, so identical houses still differ.
const windowMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.3 });
windowMat.name = 'Window_Interior';
windowMat.onBeforeCompile = (s) => {
  s.vertexShader = 'varying vec3 vWPos;\n' + s.vertexShader.replace('#include <project_vertex>',
    `#include <project_vertex>
     vec4 wpw = vec4(transformed, 1.0);
     #ifdef USE_INSTANCING
       wpw = instanceMatrix * wpw;
     #endif
     vWPos = (modelMatrix * wpw).xyz;`);
  s.fragmentShader = `varying vec3 vWPos;
    float winHash() { vec3 c = floor(vWPos / vec3(1.4, 1.6, 1.4)); return fract(sin(dot(c, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
    ` + s.fragmentShader
    .replace('#include <color_fragment>', `#include <color_fragment>
      float wh = winHash();
      vec3 wc = wh < 0.35 ? vec3(0.022, 0.024, 0.028) : wh < 0.6 ? vec3(0.20, 0.17, 0.13) : wh < 0.8 ? vec3(0.05, 0.045, 0.04) : wh < 0.95 ? vec3(0.26, 0.24, 0.21) : vec3(0.32, 0.27, 0.21);   // curtains kept darker than the sky
      diffuseColor.rgb = wc * (0.8 + 0.2 * sin((vWPos.x + vWPos.z) * 14.0));`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      if (winHash() > 0.95) totalEmissiveRadiance += vec3(1.0, 0.72, 0.45) * 1.0;`);
};

// Ground layers sit only 1-6 cm apart (ground 0, grass 0.05-0.06, paving 0.08, asphalt 0.11-0.14, lane paint +0.005).
// Far away the depth buffer can't separate them and they flicker, so give each layer an explicit draw priority:
// positive offset pushes a surface back, negative pulls it forward.
const LAYER_OFFSET = { Ground_Urban: 4, Grass: 1, Grass_Dark: 0, Sidewalk: -1, Paving_Plaza: -2, Water: -2, Asphalt: -3, Lane_White: -5 };
let waterNormal = null;
// Polished stone, varnished wood and metals get a clear-coat layer so they pick up sharp sky reflections
// like the Cycles render (columns, steps, doors, lanterns, railings).
const PHYS = {
  Marble_Dark: { clearcoat: 1.0, clearcoatRoughness: 0.04, env: 1.4 }, Marble_Cream: { clearcoat: 0.8, clearcoatRoughness: 0.06 },
  Granite_Black: { clearcoat: 0.7, clearcoatRoughness: 0.08 }, Wood_Door: { clearcoat: 0.6, clearcoatRoughness: 0.12 },
  Lamp_Gold: { clearcoat: 0.3, env: 1.5 }, Frame_Bronze: { env: 1.3 }, Metal_Dark: { clearcoat: 0.5, clearcoatRoughness: 0.2 },
};
const physCache = new Map();
function toPhysical(m, extra) {
  const key = m.uuid; if (physCache.has(key)) return physCache.get(key);
  const p = new THREE.MeshPhysicalMaterial();
  for (const k of ['name', 'map', 'normalMap', 'roughnessMap', 'roughness', 'metalness', 'emissive', 'emissiveMap', 'emissiveIntensity',
    'envMapIntensity', 'vertexColors', 'side', 'transparent', 'opacity', 'alphaTest']) {
    const v = m[k]; p[k] = v && v.isColor ? v.clone() : v;
  }
  p.color.copy(m.color); if (m.normalScale) p.normalScale.copy(m.normalScale);
  p.clearcoat = extra.clearcoat ?? 0; p.clearcoatRoughness = extra.clearcoatRoughness ?? 0.1;
  if (extra.env) p.envMapIntensity = extra.env;
  p.userData = { ...m.userData, upgraded: true };
  physCache.set(key, p);
  return p;
}
function upgradeMaterial(m) {
  if (m && physCache.has(m.uuid)) return physCache.get(m.uuid);
  if (!m || m.userData.upgraded) return m;
  const base = m.name.replace(/\.\d+$/, '');
  if (base === 'Window_Dark') return windowMat;
  const cfg = MATS[base];
  m.userData.upgraded = true;
  m.envMapIntensity = 1.0;
  if (LAYER_OFFSET[base] !== undefined) {
    m.polygonOffset = true; m.polygonOffsetFactor = LAYER_OFFSET[base]; m.polygonOffsetUnits = LAYER_OFFSET[base] * 2;
    addGroundBake(m);
  }
  if (!cfg) return m;
  if (cfg.white) m.color.set(0xffffff);
  if (cfg.color) m.color.set(cfg.color);
  if (base === 'Asphalt') m.color.setRGB(1.3, 1.3, 1.3);   // sunlit asphalt as light as in the render
  if (cfg.map) m.map = tex(cfg.map[0], cfg.map[1], cfg.map[2] ?? cfg.map[1]);
  if (cfg.normal) {
    m.normalMap = tex(cfg.normal[0], cfg.normal[1], cfg.normal[1], false);
    m.normalScale.set(cfg.normal[2], cfg.normal[2]);
    if (base === 'Water') waterNormal = m.normalMap;
  }
  if (cfg.rough) m.roughnessMap = tex(cfg.rough[0], cfg.rough[1], cfg.rough[2], false);
  if (cfg.roughness !== undefined) m.roughness = cfg.roughness;
  if (cfg.metalness !== undefined) m.metalness = cfg.metalness;
  if (cfg.env) m.envMapIntensity = cfg.env;
  if (cfg.emissiveIntensity) m.emissiveIntensity = cfg.emissiveIntensity;
  m.needsUpdate = true;
  if (PHYS[base]) return toPhysical(m, PHYS[base]);
  return m;
}
const NO_CAST = /^(Ground|Roads_Ground|Lake_|Trees_Far|Plaza_Central|BG_Merged|BG_LowRise|Rail_Viaduct)/;
function prepare(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (Array.isArray(o.material)) o.material = o.material.map(upgradeMaterial);
    else o.material = upgradeMaterial(o.material);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (o.geometry.attributes.color) mats.forEach((m) => { if (m.vertexColors) { addVertexAO(m); addGroundBake(m, 'object', 5.0); } });
    const top = o.parent && o.parent.type !== 'Scene' && o.parent.parent ? o.parent : o;
    o.receiveShadow = true;
    o.castShadow = !NO_CAST.test(o.name) && !NO_CAST.test(top.name);
    if (mats.some((m) => m.name.startsWith('Tower_Fade'))) {   // fading apartment towers
      mats.forEach((m) => { if (m.name.startsWith('Tower_Fade')) { m.transparent = true; m.depthWrite = false; } });
      o.renderOrder = 10; o.castShadow = false;
    }
  });
}

// ---------- loaders
const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
const loader = new GLTFLoader().setDRACOLoader(draco);
const load = (f) => loader.loadAsync(ASSETS + f + VER);
const getJSON = (f) => fetch(ASSETS + f + VER).then((r) => r.json());
const pickables = [];
const treeChunks = [];

// ---------- instancing helpers
const leafMats = {};
function leafMaterial(name) {
  if (leafMats[name]) return leafMats[name];
  const m = new THREE.MeshStandardMaterial({
    map: tex(name === 'Leaf_B' ? 'leaf_cluster_b.webp' : 'leaf_cluster_a.webp', 1),
    alphaTest: 0.45, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.75, metalness: 0,
  });
  m.onBeforeCompile = (s) => {   // cheap translucency: brighten back-lit leaves
    s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_end>',
      '#include <lights_fragment_end>\n reflectedLight.indirectDiffuse += diffuseColor.rgb * 0.18;');
  };
  addGroundBake(m, 'object', 6.0);
  return (leafMats[name] = m);
}
const barkMat = new THREE.MeshStandardMaterial({ color: 0x4a3b2c, roughness: 0.95 });
addGroundBake(barkMat, 'object', 6.0);
function templateParts(root) {          // flatten a glTF node into [geometry, material, localMatrix]
  const parts = [];
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  root.traverse((o) => { if (o.isMesh) parts.push([o.geometry, o.material, new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)]); });
  return parts;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();
// items: [x, y, z, scale, rotY, ...]; foliage parts get leaf materials + per-instance tint
function instancedFrom(lib, tmplName, items, { shadow = true, foliage = true } = {}) {
  const tmpl = lib.getObjectByName(tmplName);
  if (!tmpl) return [];
  return templateParts(tmpl).map(([geo, mat, local]) => {
    const isLeaf = /Leaf/.test(mat.name);
    const material = foliage ? (isLeaf ? leafMaterial(mat.name.replace(/\.\d+$/, '')) : barkMat) : mat;
    if (!foliage) addGroundBake(material, 'object', 4.5);   // lamp posts
    const im = new THREE.InstancedMesh(geo, material, items.length);
    items.forEach((t, k) => {
      _p.set(t[0], t[1], t[2]); _q.setFromAxisAngle(_Y, t[4] ?? 0); _s.setScalar(t[3] ?? 1);
      _m.compose(_p, _q, _s).multiply(local); im.setMatrixAt(k, _m);
      if (foliage && isLeaf) {
        const h = Math.abs((Math.sin(k * 12.9898 + t[0]) * 43758.5453) % 1);
        _col.setHSL(0.24 + 0.04 * h, 0.35 + 0.15 * h, 0.55 + 0.12 * h); im.setColorAt(k, _col);
      }
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = shadow; im.receiveShadow = true;
    scene.add(im);
    return im;
  });
}
function byCell(list, cell, keyFn) {
  const cells = new Map();
  for (const t of list) {
    const key = `${keyFn(t)}|${Math.floor(t[0] / cell)}|${Math.floor(t[2] / cell)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(t);
  }
  return cells;
}
function buildTrees(lib, list) {
  for (const [key, items] of byCell(list, 120, (t) => t[5])) {
    const name = key.split('|')[0];
    const c = new THREE.Vector3();
    items.forEach((t) => c.add(_p.set(t[0], t[1], t[2]))); c.divideScalar(items.length);
    treeChunks.push({
      center: c,
      near: instancedFrom(lib, name, items, { shadow: true }),
      far: instancedFrom(lib, name.replace(/^W_/, 'W2_'), items, { shadow: false }),
      lowSkip: false, state: null,   // mobile already thins trees one by one; never drop whole chunks
    });
  }
}
const NEAR_TREES = BAKED ? 160 : 230;
function updateTreeLOD() {
  for (const ch of treeChunks) {
    const show = HIGH || !ch.lowSkip;
    const state = show ? (camera.position.distanceTo(ch.center) < NEAR_TREES ? 1 : 2) : 0;
    if (state === ch.state) continue;
    ch.near.forEach((im) => { im.visible = state === 1; });
    ch.far.forEach((im) => { im.visible = state === 2; });
    ch.state = state;
  }
}
function buildBushes(lib, list) {
  for (const [key, items] of byCell(list, 100, (t) => t[5])) instancedFrom(lib, key.split('|')[0], items, { shadow: HIGH });
}
function buildLamps(lib, list) {
  // the outer (west) row of the x = -145 street would stand on the asphalt: there is no sidewalk on that side
  const onPavement = list.filter((p) => p[0] > -149);
  instancedFrom(lib, 'W_Lamp_Post', onPavement.map((p) => [p[0], p[1], p[2], 1, 0]), { shadow: true, foliage: false });
}
const PAINT = [0xd9d9d9, 0x0d0d10, 0x74777c, 0xf2f2ee, 0x6e0c0c, 0x13254a, 0x3a3a3c, 0x9aa0a6];
function buildCars(lib, list) {
  const groups = {};
  list.forEach((c) => (groups[c[4]] ||= []).push(c));
  for (const [name, items] of Object.entries(groups)) {
    const tmpl = lib.getObjectByName(name);
    if (!tmpl) continue;
    templateParts(tmpl).forEach(([geo, mat, local]) => {
      const isPaint = /Car_Paint/.test(mat.name);
      let material = mat;
      if (isPaint) material = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.45, clearcoat: 1, clearcoatRoughness: 0.06 });
      else if (/Car_Glass/.test(mat.name)) { material = mat.clone(); material.roughness = 0.03; material.envMapIntensity = 2; }
      addGroundBake(material, 'object', 2.0);                 // cars sit fully inside ground shadows
      const im = new THREE.InstancedMesh(geo, material, items.length);
      items.forEach((c, k) => {
        _p.set(c[0], c[1], c[2]); _q.setFromAxisAngle(_Y, c[3]); _s.set(1, 1, 1);
        _m.compose(_p, _q, _s).multiply(local); im.setMatrixAt(k, _m);
        if (isPaint) im.setColorAt(k, new THREE.Color(PAINT[c[5] % PAINT.length]));
      });
      im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere(); im.castShadow = true; im.receiveShadow = true;
      scene.add(im);
    });
  }
}

// ---------- houses: one InstancedMesh per (type, LOD level, material part); LOD chosen per house on the CPU
const houses = [];
const houseSets = {};          // "type|cell" -> [level][part] InstancedMesh
let houseDist = [0, 220, 1200];
const HOUSE_CELL = 1e6;        // one group per house type: grouping by cell cost more draw calls than it saved on mobile
// Each instance may carry "c": the centre used for LOD and culling (shophouse rows are split into ~30 m
// segments that share the row's transform but sit at different places along it).
function buildHouses(lib, data) {
  houseDist = data.lodDistances;
  for (const it of data.instances) {
    const pos = new THREE.Vector3().fromArray(it.p);
    const centre = it.c ? new THREE.Vector3().fromArray(it.c) : pos.clone();
    const matrix = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(_Y, it.ry), new THREE.Vector3(1, 1, 1));
    const key = `${it.type}|${Math.floor(centre.x / HOUSE_CELL)}|${Math.floor(centre.z / HOUSE_CELL)}`;
    houses.push({ name: it.name, type: it.type, key, pos: centre, matrix, level: -1 });
  }
  const counts = {};
  houses.forEach((h) => { counts[h.key] = (counts[h.key] || 0) + 1; });
  for (const key of Object.keys(counts)) {
    const type = key.split('|')[0];
    houseSets[key] = [0, 1, 2].map((lvl) => {
      const src = lib.getObjectByName(`${type}_LOD${lvl}`);
      if (!src) return [];
      return templateParts(src).map(([geo, mat, local]) => {
        const im = new THREE.InstancedMesh(geo, mat, counts[key]);
        im.count = 0; im.castShadow = true; im.receiveShadow = true;
        im.userData = { local, order: [] };
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        scene.add(im); pickables.push(im);
        return im;
      });
    });
  }
  updateHouseLOD(true);
}
const _hm = new THREE.Matrix4();
function updateHouseLOD(force = false) {
  const dirty = new Set();
  for (const h of houses) {
    const d = camera.position.distanceTo(h.pos);
    let lvl = 0;
    for (let i = 1; i < houseDist.length; i++) if (d >= houseDist[i] * (h.level >= i ? 0.95 : 1.0)) lvl = i;
    if (force || lvl !== h.level) { h.level = lvl; dirty.add(h.key); }
  }
  for (const key of dirty) {
    const levels = houseSets[key];
    levels.forEach((parts, lvl) => {
      const bucket = houses.filter((h) => h.key === key && h.level === lvl);
      parts.forEach((im) => {
        bucket.forEach((h, k) => im.setMatrixAt(k, _hm.multiplyMatrices(h.matrix, im.userData.local)));
        im.count = bucket.length; im.userData.order = bucket;
        im.instanceMatrix.needsUpdate = true;
        if (bucket.length) im.computeBoundingSphere();
      });
    });
  }
}

// ---------- automatic camera tour (closed loop) --------------------------------------------------------------
// [position], [look-at], speed m/s.  Orbit the plaza -> dive into the villa street -> along the south ring road
// past the villas -> round the south-west shophouse corner -> north along the shophouse street -> climb back.
const PC = [45, 4, 0];                                     // plaza centre
const orbit = (deg, r = 120, h = 58) => [PC[0] + r * Math.cos(deg * Math.PI / 180), h, PC[2] + r * Math.sin(deg * Math.PI / 180)];
const TOUR = [   // stays inside the project: only the detailed streets
  [[45, 55, -25], [0, 4, 11], 28],                         // opening: high over the east end of Ngoc Lan, dive in (~4.5 s)
  [[28, 22, 4], [-10, 5, 11], 18],
  [[14, 7, 11], [-30, 5, 11], 9],                          // Ngoc Lan: duplex row right, detached villas left
  [[-20, 6.5, 11], [-70, 5, 11], 7.5],
  [[-60, 6.5, 11], [-110, 5, 11], 7.5],
  [[-92, 6.5, 11], [-100, 5, 40], 7],                      // south along the street west of the plaza
  [[-100, 6.8, 30], [-100, 5, 80], 7.5],
  [[-100, 6.8, 72], [-100, 5, 118], 7.5],
  [[-98, 7, 112], [-60, 5, 124], 7],                       // east along Hoa Sua Trang: villas 04 left, duplex 06B right
  [[-70, 6.5, 122], [-20, 5, 122], 7.5],
  [[-30, 6.5, 122], [10, 5, 122], 7.5],
  [[2, 7, 128], [20, 6, 108], 7],                          // round the roundabout, turn north
  [[23.5, 8, 106], [22, 7, 70], 7],                        // President street: President villas on the right
  [[23.5, 8, 75], [22, 7, 40], 7.5],
  [[23.5, 9, 42], [21, 8, 5], 7.5],
  [[24, 11, 18], [20, 8, -10], 8],
  [[32, 30, -5], [0, 4, 11], 14],                          // climb back to the start
];
const tour = (() => {
  const P = TOUR.map((k) => new THREE.Vector3(...k[0]));
  const L = TOUR.map((k) => new THREE.Vector3(...k[1]));
  const V = TOUR.map((k) => k[2]);
  const cp = new THREE.CatmullRomCurve3(P, true, 'centripetal');
  const cl = new THREE.CatmullRomCurve3(L, true, 'centripetal');
  const n = P.length, seg = [];
  let total = 0;
  for (let i = 0; i < n; i++) {                            // measure each segment on the spline itself
    let len = 0, prev = cp.getPoint(i / n);
    for (let k = 1; k <= 20; k++) { const q = cp.getPoint((i + k / 20) / n); len += q.distanceTo(prev); prev = q; }
    const v0 = V[i], v1 = V[(i + 1) % n];
    const dur = len / ((v0 + v1) / 2);
    seg.push({ t0: total, dur, v0, v1, len }); total += dur;
  }
  return { cp, cl, seg, total, n };
})();
// Keep the low-flying part of the tour clear of tree crowns: drop trees whose crown reaches the flight path.
const CROWN = { W_Tree_Round_L: 5.5, W_Tree_Round_M: 4.0, W_Tree_Spread: 6.5, W_Tree_Column: 2.4, W_Tree_Street: 3.0, W_Tree_Round_S: 2.8 };
function clearTourPath(trees) {
  const low = [];
  const q = new THREE.Vector3();
  for (let k = 0; k < 3000; k++) { tour.cp.getPoint(k / 3000, q); if (q.y < 25) low.push([q.x, q.z]); }
  const before = trees.length;
  const kept = trees.filter((t) => {
    const r = (CROWN[t[5]] || 4) * t[3] + 1.5;
    for (const [x, z] of low) { const dx = t[0] - x, dz = t[2] - z; if (dx * dx + dz * dz < r * r) return false; }
    return true;
  });
  console.info(`tour clearance: removed ${before - kept.length} trees`);
  return kept;
}
const tourState = { playing: true, t: 0, idle: 0 };
const _tp = new THREE.Vector3(), _tl = new THREE.Vector3();
function tourPose(t, outP, outL) {
  t = ((t % tour.total) + tour.total) % tour.total;
  let i = tour.seg.findIndex((s) => t < s.t0 + s.dur); if (i < 0) i = tour.n - 1;
  const s = tour.seg[i], dt = t - s.t0;
  const dist = s.v0 * dt + (s.v1 - s.v0) * dt * dt / (2 * s.dur);   // linear speed ramp inside the segment
  const u = (i + Math.min(1, dist / s.len)) / tour.n;
  tour.cp.getPoint(u, outP); tour.cl.getPoint(u, outL);
}
function setTour(on) {
  tourState.playing = on; tourState.idle = 0;
  if (on) {                                             // glide from wherever the user left the camera
    tourPose(tourState.t, _tp, _tl);
    flight = { t0: performance.now(), dur: 2200, fromPos: camera.position.clone(), fromTarget: controls.target.clone(), pos: _tp.clone(), target: _tl.clone(), resumeTour: true };
    controls.enabled = false;
  } else { flight = null; controls.enabled = true; }
  document.getElementById('tourBtn').textContent = on ? '❚❚ Dừng tour' : '▶ Chạy tour';
  document.getElementById('tourBtn').classList.toggle('on', on);
}

// ---------- camera presets / constraints
let flight = null;
function goToCam(name, instant = false) {
  if (tourState.playing) setTour(false);
  const pr = PRESETS[name] || PRESETS.overview;
  const to = { pos: new THREE.Vector3(...pr.pos), target: new THREE.Vector3(...pr.target) };
  if (instant) { camera.position.copy(to.pos); controls.target.copy(to.target); controls.update(); }
  else { flight = { t0: performance.now(), dur: 1400, fromPos: camera.position.clone(), fromTarget: controls.target.clone(), ...to }; controls.enabled = false; }
  document.querySelectorAll('#btns [data-cam]').forEach((b) => b.classList.toggle('on', b.dataset.cam === name));
}
function updateFlight(now) {
  if (!flight) return false;
  const k = Math.min(1, (now - flight.t0) / flight.dur);
  const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  camera.position.lerpVectors(flight.fromPos, flight.pos, e);
  controls.target.lerpVectors(flight.fromTarget, flight.target, e);
  camera.lookAt(controls.target);
  if (k >= 1) { const resume = flight.resumeTour; flight = null; if (!resume) controls.enabled = true; }
  return true;
}
const _shift = new THREE.Vector3();
function clampToDistrict() {
  const t = controls.target;
  _shift.set(THREE.MathUtils.clamp(t.x, FOCUS.minX, FOCUS.maxX) - t.x, THREE.MathUtils.clamp(t.y, 0, FOCUS.maxY) - t.y,
    THREE.MathUtils.clamp(t.z, FOCUS.minZ, FOCUS.maxZ) - t.z);
  if (_shift.lengthSq() > 0) { t.add(_shift); camera.position.add(_shift); }
  if (camera.position.y < 3) camera.position.y = 3;
}

// ---------- GPU warm-up: compile every shader and upload every buffer once, behind the loading screen,
// so trees / LOD0 houses appearing during the tour don't stall a frame (which looks like the camera jumping).
async function warmUp() {
  scene.traverse((o) => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(csmMaterial); });
  if (csm) csm.update();
  const culled = [];
  scene.traverse((o) => { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; culled.push(o); } });
  treeChunks.forEach((ch) => { ch.near.forEach((im) => { im.visible = true; }); ch.far.forEach((im) => { im.visible = true; }); });
  for (const levels of Object.values(houseSets)) levels.forEach((parts) => parts.forEach((im) => { im.count = Math.max(1, im.count); }));
  try { if (renderer.compileAsync) await renderer.compileAsync(scene, camera); } catch (e) { /* fall back to a plain render */ }
  composer.render();                                // uploads geometry, textures and shadow-pass shaders
  renderer.getContext().finish();
  culled.forEach((o) => { o.frustumCulled = true; });
  treeChunks.forEach((ch) => { ch.state = null; });
  updateTreeLOD();
  updateHouseLOD(true);
}

// ---------- load everything
async function init() {
  const veg = getJSON('vegetation_cars.json');
  const tc = load('trees_cars.glb');
  // Desktop and mobile share the instanced pipeline (≈ 1 draw call per house type / LOD / material instead of
  // one per house). Mobile switches to lighter LODs sooner.
  const [ctx, hs, data] = await Promise.all([load('context.glb'), load('houses_lod.glb'), getJSON('houses_instances.json')]);
  data.lodDistances = MOBILE ? [0, 85, 600] : [0, 320, 1200];   // phone: a baluster is ~1-2 px at 85 m; LOD1 keeps the same massing and facade
  prepare(ctx.scene); prepare(hs.scene); scene.add(ctx.scene);
  buildHouses(hs.scene, data);
  const [lib, vc] = await Promise.all([tc, veg]);
  prepare(lib.scene);
  const thin = (a) => (MOBILE ? a.filter((_, i) => i % 2 === 0) : a);
  buildTrees(lib.scene, thin(clearTourPath(vc.trees)));
  buildBushes(lib.scene, thin(vc.bushes || []));
  buildLamps(lib.scene, vc.lamps || []);
  buildCars(lib.scene, vc.cars);
  document.getElementById('mode').textContent = MOBILE ? 'Mobile' : `Desktop (${houses.length} căn)`;
  document.getElementById('modeBtn').textContent = MOBILE ? 'Chuyển bản desktop' : 'Chuyển bản mobile';
  document.getElementById('loading').textContent = 'Đang chuẩn bị GPU…';
  await new Promise((r) => setTimeout(r, 30));
  await warmUp();
  document.getElementById('loading').remove();
  Object.assign(window.__p3d, { grade, hemi, composer, csm, tour, tourState, setQuality: (h) => { HIGH = h; applyQuality(); }, goToCam, setTour });
  applyQuality();
  tourPose(0, camera.position, controls.target); camera.lookAt(controls.target);
  setTour(true); flight = null; controls.enabled = false;          // start the tour immediately
}

// ---------- UI
document.querySelectorAll('#btns [data-cam]').forEach((b) => b.addEventListener('click', () => goToCam(b.dataset.cam)));
document.getElementById('modeBtn').addEventListener('click', () => { location.search = MOBILE ? '?mode=desktop' : '?mobile'; });
document.getElementById('qBtn').addEventListener('click', () => {   // realtime vs baked lighting need different shaders
  const p = new URLSearchParams(location.search); p.set('q', HIGH ? 'low' : 'high'); location.search = p.toString();
});
document.getElementById('tourBtn').addEventListener('click', () => setTour(!tourState.playing));
const userInput = () => { tourState.idle = 0; if (tourState.playing) setTour(false); };
renderer.domElement.addEventListener('pointerdown', userInput);
renderer.domElement.addEventListener('wheel', userInput, { passive: true });
const IDLE_RESUME = 25;   // seconds without input -> the tour continues by itself
const ray = new THREE.Raycaster();
renderer.domElement.addEventListener('dblclick', (e) => {
  const p = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(p, camera);
  const hit = ray.intersectObjects(pickables, true)[0];
  let name = '';
  if (hit?.object?.isInstancedMesh && hit.instanceId !== undefined) name = hit.object.userData.order?.[hit.instanceId]?.name || '';
  document.getElementById('picked').textContent = name ? `Đã chọn: ${name}` : '';
});
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  if (csm) csm.updateFrustums();
});

// ---------- loop + stats
const el = (id) => document.getElementById(id);
window.__p3d = { THREE, scene, camera, controls, renderer };
let frames = 0, last = performance.now(), prevNow = performance.now();
const _lookM = new THREE.Matrix4(), _lookQ = new THREE.Quaternion();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - prevNow) / 1000); prevNow = now;
  const flying = updateFlight(now);
  if (tourState.playing && !flying) {
    tourState.t += dt;
    tourPose(tourState.t, camera.position, controls.target);
    // ease the view direction toward the look-at point (no instant snaps when the target swings)
    _lookM.lookAt(camera.position, controls.target, camera.up);
    _lookQ.setFromRotationMatrix(_lookM);
    camera.quaternion.slerp(_lookQ, 1 - Math.exp(-dt * 3.5));
  } else if (!flying) {
    controls.update(); clampToDistrict();
    tourState.idle += dt;
    if (tourState.idle > IDLE_RESUME) setTour(true);
  }
  updateSun();
  if (frames % 8 === 0) { updateTreeLOD(); updateHouseLOD(); }
  if (waterNormal) waterNormal.offset.set(now * 0.000004, now * 0.000006);
  renderer.info.reset();
  composer.render();
  frames++;
  if (now - last > 500) {
    el('fps').textContent = Math.round((frames * 1000) / (now - last));
    el('calls').textContent = renderer.info.render.calls;
    el('tris').textContent = renderer.info.render.triangles.toLocaleString('vi-VN');
    if (houses.length) { const c = [0, 0, 0]; for (const h of houses) c[h.level]++; el('lods').textContent = c.join(' / '); }
    else el('lods').textContent = 'LOD1 cố định';
    frames = 0; last = now;
  }
});

init().catch((err) => { console.error(err); el('loading').textContent = 'Lỗi tải mô hình: ' + err.message; });
