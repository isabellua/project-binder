import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  catalog, closureLabel, findByAspect, findByDims, parseCover, parseLuva, ringSpec,
  type CatalogEntry, type CoverLayout, type LuvaLayout, type Part,
} from './layout';
import { buildBinder, buildLuva, placeholderCover, placeholderLuva, type BinderModel, type LuvaModel } from './binder3d';
import { loadArt, setMaxTextureSize, type LoadedArt } from './loaders';
import icoUpload from '@phosphor-icons/core/assets/regular/upload-simple.svg?raw';
import icoBook from '@phosphor-icons/core/assets/regular/book-open.svg?raw';
import icoFrame from '@phosphor-icons/core/assets/regular/frame-corners.svg?raw';
import icoCamera from '@phosphor-icons/core/assets/regular/camera.svg?raw';
import icoCube from '@phosphor-icons/core/assets/regular/cube.svg?raw';
import icoStack from '@phosphor-icons/core/assets/regular/stack.svg?raw';
import icoX from '@phosphor-icons/core/assets/bold/x-bold.svg?raw';
import icoSun from '@phosphor-icons/core/assets/regular/sun.svg?raw';
import icoMoon from '@phosphor-icons/core/assets/regular/moon.svg?raw';
import icoDownload from '@phosphor-icons/core/assets/regular/download-simple.svg?raw';

const icons: Record<string, string> = {
  'upload-simple': icoUpload, 'book-open': icoBook, 'frame-corners': icoFrame,
  camera: icoCamera, cube: icoCube, stack: icoStack, x: icoX, sun: icoSun, moon: icoMoon, 'download-simple': icoDownload,
};
for (const el of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  el.innerHTML = icons[el.dataset.icon!] ?? '';
  el.setAttribute('aria-hidden', 'true');
}

// ---------- tema claro/escuro ----------
type Theme = 'light' | 'dark';
const THEME_KEY = 'binder-theme';
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  (document.getElementById('themeColor') as HTMLMetaElement | null)?.setAttribute('content', t === 'dark' ? '#141518' : '#eef0f2');
  const btn = document.getElementById('btnTheme')!;
  const next = t === 'dark' ? 'claro' : 'escuro';
  btn.setAttribute('aria-label', `Mudar para tema ${next}`);
  btn.title = `Mudar para tema ${next}`;
  btn.querySelector('.icon')!.innerHTML = t === 'dark' ? icoSun : icoMoon;
}
const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } })();
applyTheme(savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : systemDark.matches ? 'dark' : 'light');
document.getElementById('btnTheme')!.addEventListener('click', () => {
  const t: Theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, t); } catch { /* modo privado */ }
  applyTheme(t);
});
// sem escolha salva, acompanha a mudança do sistema
systemDark.addEventListener('change', e => {
  let saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* ignora */ }
  if (!saved) applyTheme(e.matches ? 'dark' : 'light');
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- cena ----------
const viewport = $('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
viewport.appendChild(renderer.domElement);
setMaxTextureSize(renderer.capabilities.maxTextureSize);
const aniso = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.9;

const camera = new THREE.PerspectiveCamera(32, 1, 5, 20000);
camera.position.set(520, 260, 620);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI / 2 - 0.01; // não passa para baixo do chão

const sun = new THREE.DirectionalLight('#ffffff', 1.2);
sun.position.set(300, 700, 400);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = sun.shadow.camera.bottom = -700;
sun.shadow.camera.right = sun.shadow.camera.top = 700;
sun.shadow.camera.far = 3000;
sun.shadow.bias = -0.0005;
scene.add(sun, sun.target);

/** luz principal acompanha a câmera: sempre um pouco à direita e acima de quem olha */
const _off = new THREE.Vector3();
function followLight() {
  const t = controls.target;
  _off.subVectors(camera.position, t);
  const az = Math.atan2(_off.x, _off.z);
  const a = az + 0.6, el = 0.95, R = 1500;
  sun.position.set(t.x + Math.sin(a) * Math.cos(el) * R, t.y + Math.sin(el) * R, t.z + Math.cos(a) * Math.cos(el) * R);
  sun.target.position.copy(t);
  scene.environmentRotation.y = az;
}

/*
 * Plano de corte próximo (near) ajustado à distância real até o modelo: de longe fica maior
 * (precisão de profundidade), de perto encolhe até 0.5mm para o binder não aparecer fatiado.
 */
const _box = new THREE.Box3();
const _ray = new THREE.Ray(), _hit = new THREE.Vector3();
let modelSize = 500;
function updateNear() {
  _box.setFromObject(stage);
  if (_box.isEmpty()) return;
  // o alvo da órbita fica dentro do binder: o zoom para antes de a câmera entrar nele
  _ray.origin.copy(controls.target);
  _ray.direction.subVectors(camera.position, controls.target).normalize();
  const exit = _box.containsPoint(controls.target) && _ray.intersectBox(_box, _hit) ? _hit.distanceTo(controls.target) : 0;
  controls.minDistance = exit + Math.max(8, modelSize * 0.03);
  const d = _box.distanceToPoint(camera.position);
  const near = THREE.MathUtils.clamp(d * 0.5, 0.5, modelSize / 100);
  if (Math.abs(near - camera.near) > 0.01) { camera.near = near; camera.updateProjectionMatrix(); }
}

const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.ShadowMaterial({ opacity: 0.12 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const stage = new THREE.Group();
scene.add(stage);

function resize() {
  const r = viewport.getBoundingClientRect();
  renderer.setSize(r.width, r.height);
  camera.aspect = r.width / Math.max(1, r.height);
  // centraliza o modelo na área livre ao lado do painel flutuante
  const panel = document.getElementById('controls');
  const wide = r.width > 760;
  const dx = panel && wide ? panel.getBoundingClientRect().right / 2 : 0;
  const dy = wide ? 0 : 36; // no celular, sobe o modelo acima do dock
  camera.setViewOffset(r.width, r.height, -dx, dy, r.width, r.height);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
resize();

// ---------- estado ----------
interface Slot<L> { art: LoadedArt | null; layout: L | null }
const state = {
  model: null as CatalogEntry | null,
  capa: { art: null, layout: null } as Slot<CoverLayout>,
  interna: { art: null, layout: null } as Slot<CoverLayout>,
  luva: { art: null, layout: null } as Slot<LuvaLayout>,
  open: 0,
  rings: 0,
  /** 0 = luva ao lado, 1 = binder dentro da luva */
  slide: 0,
};
let binder: BinderModel | null = null;
let luva: LuvaModel | null = null;

const capaModels = catalog.filter(e => e.part === 'capa');
const modelLabel = (e: CatalogEntry) =>
  `${e.size}${e.garra ? ` · garra ${e.garra}mm` : ''} · ${closureLabel(e.closure)}${e.variant ? ` · ${e.variant}` : ''}`;

// seleção em cascata: tamanho > garra (furos) > fechamento > tipo
type ClosureKind = 'magnetico' | 'simples';
type VariantKind = 'simples' | 'frontal' | '7bolsos';
const closureKind = (e: CatalogEntry): ClosureKind => (e.closure === 'simples' ? 'simples' : 'magnetico');
const variantKind = (e: CatalogEntry): VariantKind => (e.variant ? '7bolsos' : e.closure === 'aba-frontal' ? 'frontal' : 'simples');
const SIZE_ORDER = ['A8', 'A5', 'A5 WIDE', 'A5 EXTRA WIDE', 'A4', 'A4 WIDE'];
const VARIANT_LABEL: Record<VariantKind, string> = { simples: 'Aba simples', frontal: 'Aba frontal', '7bolsos': '7 bolsos' };
const sizes = [...new Set(capaModels.map(e => e.size))].sort((a, b) => SIZE_ORDER.indexOf(a) - SIZE_ORDER.indexOf(b));

// ---------- UI ----------
const selSize = $<HTMLSelectElement>('size');
const selGarra = $<HTMLSelectElement>('garra');
const selClosure = $<HTMLSelectElement>('closure');
const selVariant = $<HTMLSelectElement>('variant');
const chkRings = $<HTMLInputElement>('showRings');
const chkLuva = $<HTMLInputElement>('showLuva');
const chkInside = $<HTMLInputElement>('inLuva');
const rngOpen = $<HTMLInputElement>('open');
const msg = $('messages');

const fill = (sel: HTMLSelectElement, opts: [string, string][], value: string) => {
  sel.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sel.value = value;
  sel.disabled = opts.length < 2;
};
fill(selSize, sizes.map(z => [z, z]), sizes[0]);

/** opções de garra do tamanho: uma por combinação garra + quantidade de furos */
function garraOptions(size: string): { key: string; garra: number | null; count: number; label: string }[] {
  const garras = [...new Set(capaModels.filter(e => e.size === size).map(e => e.garra))].sort((a, b) => (a ?? 0) - (b ?? 0));
  return garras.flatMap(g => ringSpec(size, g).counts.map(c => ({
    key: `${g}:${c}`, garra: g, count: c, label: `${g ?? '?'}mm (${c} furos)`,
  })));
}

/** escolhe o modelo mais próximo do pedido e atualiza a cena */
function pick(size: string, garraKey?: string, ck?: ClosureKind, vk?: VariantKind) {
  const gopts = garraOptions(size);
  const g = gopts.find(o => o.key === garraKey) ?? gopts.find(o => garraKey && o.garra === Number(garraKey.split(':')[0])) ?? gopts[0];
  const same = capaModels.filter(e => e.size === size && e.garra === g.garra);
  const byClosure = same.filter(e => closureKind(e) === ck);
  const pool = byClosure.length ? byClosure : same;
  const e = pool.find(m => variantKind(m) === vk) ?? pool.find(m => variantKind(m) === 'simples') ?? pool[0];
  state.rings = g.count;
  if (e === state.model) { syncSelectors(e); rebuild(); return; }
  setModel(e);
}

function syncSelectors(e: CatalogEntry) {
  selSize.value = e.size;
  const gopts = garraOptions(e.size);
  const cur = gopts.find(o => o.garra === e.garra && o.count === state.rings) ?? gopts.find(o => o.garra === e.garra)!;
  state.rings = cur.count;
  fill(selGarra, gopts.map(o => [o.key, o.label]), cur.key);
  const same = capaModels.filter(m => m.size === e.size && m.garra === e.garra);
  const kinds = (['magnetico', 'simples'] as const).filter(k => same.some(m => closureKind(m) === k));
  fill(selClosure, kinds.map(k => [k, k === 'magnetico' ? 'Magnético' : 'Simples']), closureKind(e));
  const mag = closureKind(e) === 'magnetico';
  $('variantField').hidden = !mag;
  if (mag) {
    const vs = (['simples', 'frontal', '7bolsos'] as const).filter(v => same.some(m => closureKind(m) === 'magnetico' && variantKind(m) === v));
    fill(selVariant, vs.map(v => [v, VARIANT_LABEL[v]]), variantKind(e));
  }
}

function note(text: string, kind: 'info' | 'warn' | 'error' = 'info') {
  const li = document.createElement('li');
  li.className = kind;
  li.textContent = text;
  msg.querySelector('.log-empty')?.remove();
  msg.prepend(li);
  while (msg.children.length > 6) msg.lastChild!.remove();
}

type SlotState = 'idle' | 'loading' | 'ok' | 'error';
const slotDefault: Record<Part, string> = { capa: 'Escolher arquivo', interna: 'Opcional', luva: 'Opcional' };
function setSlot(part: Part, st: SlotState, meta?: string) {
  const el = document.querySelector<HTMLElement>(`.drop[data-slot="${part}"]`);
  if (!el) return;
  if (st === 'idle') delete el.dataset.state; else el.dataset.state = st;
  el.querySelector('.drop-meta')!.textContent = meta ?? slotDefault[part];
  const rm = document.querySelector<HTMLButtonElement>(`[data-remove="${part}"]`);
  if (rm) rm.hidden = !(st === 'ok' || st === 'error');
  if (part === 'capa') $('empty').hidden = st === 'ok';
}

function syncSegmented() {
  const btnIn = document.querySelector<HTMLButtonElement>('[data-luva]');
  if (btnIn) { btnIn.hidden = !luva; btnIn.setAttribute('aria-pressed', String(!!luva && state.slide > 0.99)); }
  const btns = [...document.querySelectorAll<HTMLButtonElement>('[data-open]')];
  let best = btns[0], d = Infinity;
  for (const b of btns) { const k = Math.abs(Number(b.dataset.open) - state.open); if (k < d) { d = k; best = b; } }
  for (const b of btns) b.setAttribute('aria-pressed', String(b === best && d < 0.06 && state.slide < 0.01));
}

/*
 * Com a luva na cena o slider controla as duas coisas em sequência:
 * 0 = dentro da luva, LUVA_SPLIT = fora e fechado, 1 = aberto.
 */
const LUVA_SPLIT = 0.3;
function sliderFromState() {
  if (!luva) return state.open;
  return state.slide > 0 ? (1 - state.slide) * LUVA_SPLIT : LUVA_SPLIT + state.open * (1 - LUVA_SPLIT);
}
function syncSlider() {
  rngOpen.value = String(sliderFromState() * 100);
  rngOpen.setAttribute('aria-label', luva ? 'Tirar da luva e abrir' : 'Abertura');
}

function scaleCover(l: CoverLayout, w: number, h: number): CoverLayout {
  const sx = w / l.widthMM, sy = h / l.heightMM;
  return { ...l, widthMM: w, heightMM: h, top: l.top * sy, bottom: l.bottom * sy, panels: l.panels.map(p => ({ ...p, x0: p.x0 * sx, x1: p.x1 * sx })) };
}

const coverFromEntry = (e: CatalogEntry, mirrored: boolean) => parseCover(e.widthMM, e.heightMM, e.guidesV, e.guidesH, mirrored);

function relatedEntry(part: Part, m: CatalogEntry | null): CatalogEntry | undefined {
  if (!m) return;
  const same = catalog.filter(e => e.part === part && e.size === m.size && (e.garra === m.garra || part === 'luva' && m.size === 'A5'));
  return same.find(e => e.closure === m.closure && e.variant === m.variant) ?? same[0];
}

function setModel(e: CatalogEntry, keepArt = false) {
  state.model = e;
  syncSelectors(e);
  if (!keepArt) {
    state.capa = { art: null, layout: null };
    state.interna = { art: null, layout: null };
    state.luva = { art: null, layout: null };
    ($('fileCapa') as HTMLInputElement).value = '';
    ($('fileInterna') as HTMLInputElement).value = '';
    ($('fileLuva') as HTMLInputElement).value = '';
    for (const p of ['capa', 'interna', 'luva'] as const) setSlot(p, 'idle');
  }
  $('modelName').textContent = modelLabel(e);
  syncLuvaAvailability();
  rebuild(true);
}

function syncInsideAvailability() {
  chkInside.disabled = !chkLuva.checked;
  if (chkInside.disabled) chkInside.checked = false;
}
function syncLuvaAvailability() {
  const hasLuva = !!relatedEntry('luva', state.model);
  chkLuva.disabled = !hasLuva && !state.luva.art;
  if (chkLuva.disabled) chkLuva.checked = false;
  syncInsideAvailability();
  $('luvaInfo').textContent = hasLuva || state.luva.art ? '' : 'Este tamanho não tem luva.';
}

const fileInputs: Record<Part, string> = { capa: 'fileCapa', interna: 'fileInterna', luva: 'fileLuva' };
function removeFile(part: Part) {
  const name = state[part].art?.name;
  state[part] = { art: null, layout: null };
  $<HTMLInputElement>(fileInputs[part]).value = '';
  setSlot(part, 'idle');
  if (part === 'luva') syncLuvaAvailability();
  rebuild(part === 'capa');
  if (name) note(`${name} removido.`);
}

function rebuild(refit = false) {
  if (!state.model) return;
  binder?.dispose(); luva?.dispose();
  stage.clear();

  // capa
  let capaLayout = state.capa.layout ?? coverFromEntry(state.model, false);
  const capaCanvas = state.capa.art?.canvas ?? placeholderCover(capaLayout);
  // interna
  let intArt = null;
  if (state.interna.art && state.interna.layout) intArt = { canvas: state.interna.art.canvas, layout: state.interna.layout };
  const spec = ringSpec(state.model.size, state.model.garra);
  binder = buildBinder(
    { canvas: capaCanvas, layout: capaLayout }, intArt,
    chkRings.checked ? { spec, count: spec.counts.includes(state.rings) ? state.rings : spec.counts[0] } : null, aniso,
  );
  if (chkInside.checked && chkLuva.checked) { state.open = 0; state.slide = 1; } else state.slide = 0;
  binder.setOpen(state.open);
  stage.add(binder.root);

  // luva
  luva = null;
  if (chkLuva.checked) {
    let ll = state.luva.layout;
    if (!ll) { const le = relatedEntry('luva', state.model); if (le) ll = parseLuva(le.widthMM, le.heightMM, le.guidesV, le.guidesH); }
    if (ll) {
      luva = buildLuva(state.luva.art?.canvas ?? placeholderLuva(ll), ll, aniso);
      stage.add(luva.root);
      placeLuva();
    }
  }
  syncSlider();
  syncSegmented();
  const { height } = binder.closedSize;
  stage.position.y = height / 2 + 0.5;
  if (refit) fit();
}

/** Posição da luva: ao lado (afastando-se se o binder abrir), atrás, ou vestida no binder. */
function placeLuva() {
  if (!luva || !binder) return;
  const { spine, length } = binder.closedSize;
  const { w, d } = luva.size;
  const insideZ = -w / 2 + length / 2 + 1;   // boca da luva rente à lombada
  const behindZ = insideZ - (length + 30);    // luva atrás do binder, com folga
  let bx = spine / 2 + d / 2 + Math.max(60, length * 0.35);
  if (state.slide === 0 && state.open > 0) {
    const box = new THREE.Box3().setFromObject(binder.root);
    bx = Math.max(bx, box.max.x - stage.position.x + 30 + d / 2);
  }
  const s = state.slide;
  const ease = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
  if (s <= 0.35) luva.root.position.set(bx, 0, behindZ * ease(s / 0.35));
  else if (s <= 0.6) luva.root.position.set(bx * (1 - ease((s - 0.35) / 0.25)), 0, behindZ);
  else luva.root.position.set(0, 0, behindZ + (insideZ - behindZ) * ease((s - 0.6) / 0.4));
}

function applyPose() {
  binder?.setOpen(state.open);
  placeLuva();
  syncSlider();
  syncSegmented();
}

// ---------- animações (uma por vez; uma nova cancela a anterior) ----------
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let animToken = 0;
let animFrame = 0;
function tween(key: 'open' | 'slide', to: number, dur: number, token: number): Promise<boolean> {
  return new Promise(resolve => {
    const from = state[key];
    if (Math.abs(to - from) < 1e-4 || reduceMotion.matches) { state[key] = to; applyPose(); resolve(token === animToken); return; }
    const t0 = performance.now(), total = dur * Math.abs(to - from);
    const step = (now: number) => {
      if (token !== animToken) { resolve(false); return; }
      const k = Math.min(1, (now - t0) / total);
      state[key] = from + (to - from) * k;
      applyPose();
      if (k < 1) animFrame = requestAnimationFrame(step); else resolve(true);
    };
    animFrame = requestAnimationFrame(step);
  });
}
function newAnim() { cancelAnimationFrame(animFrame); return ++animToken; }

/** Abre/fecha o binder; se estiver dentro da luva, tira primeiro. */
async function animateOpen(target: number) {
  const tk = newAnim();
  if (state.slide > 0) {
    chkInside.checked = false;
    if (!(await tween('slide', 0, 1500, tk))) return;
  }
  await tween('open', target, 900, tk);
}

/** Coloca ou tira o binder da luva; fecha antes de colocar. */
async function animateInside(inside: boolean) {
  const tk = newAnim();
  if (!luva) { state.slide = inside ? 1 : 0; if (inside) state.open = 0; applyPose(); return; }
  if (inside) {
    if (!(await tween('open', 0, 900, tk))) return;
    await tween('slide', 1, 1500, tk);
  } else {
    await tween('slide', 0, 1500, tk);
  }
}

function fit() {
  const box = new THREE.Box3().setFromObject(stage);
  const size = box.getSize(new THREE.Vector3()).length();
  const center = box.getCenter(new THREE.Vector3());
  controls.target.copy(center);
  const dir = new THREE.Vector3(0.75, 0.35, 0.9).normalize();
  camera.position.copy(center).addScaledVector(dir, size * 2.1 * Math.max(1, 1.15 / camera.aspect));
  modelSize = size;
  camera.near = size / 100; camera.far = size * 20;
  camera.updateProjectionMatrix();
}

// ---------- uploads ----------
async function onFile(part: Part, file: File) {
  const busy = $('busy');
  busy.hidden = false;
  setSlot(part, 'loading', `Lendo ${file.name}`);
  try {
    const art = await loadArt(file);
    if (art.cmyk) note(`${art.name}: arquivo em CMYK. As cores na tela são uma aproximação do impresso.`, 'warn');
    if (part === 'luva') handleLuva(art);
    else handleCover(part, art);
    rebuild(part === 'capa');
    setSlot(part, 'ok', art.name);
  } catch (err) {
    note(`${file.name}: ${(err as Error).message}`, 'error');
    setSlot(part, 'error', 'Falha ao ler. Veja o registro.');
    console.error(err);
  } finally {
    busy.hidden = true;
  }
}

function handleCover(part: 'capa' | 'interna', art: LoadedArt) {
  const mirrored = part === 'interna';
  let layout: CoverLayout | null = null;
  let entry: CatalogEntry | undefined;

  if (art.widthMM && art.heightMM) {
    entry = findByDims(part, art.widthMM, art.heightMM);
    if (art.guidesV.length >= 4) {
      try {
        layout = parseCover(art.widthMM, art.heightMM, art.guidesV, art.guidesH, mirrored);
        note(`${art.name}: guias lidas (${layout.panels.length} faixas · ${closureLabel(layout.closure)}).`);
      } catch (e) { note(`${art.name}: ${(e as Error).message} Usando o modelo do catálogo.`, 'warn'); }
    }
    if (!layout && entry) {
      layout = scaleCover(coverFromEntry(entry, mirrored), art.widthMM, art.heightMM);
      note(`${art.name}: ${Math.round(art.widthMM)}×${Math.round(art.heightMM)} mm reconhecido como ${modelLabel(entry)}.`);
    }
  } else {
    const aspect = art.canvas.width / art.canvas.height;
    const cands = findByAspect(part, aspect);
    entry = cands.find(c => state.model && c.size === state.model.size && c.closure === state.model.closure) ?? cands[0];
    if (entry) note(`${art.name}: proporção compatível com ${modelLabel(entry)}. Imagem sem medidas: confira o modelo.`, 'warn');
  }

  if (part === 'capa') {
    if (entry && entry.file !== state.model?.file) setModel(entry, true);
    if (!layout) {
      const base = coverFromEntry(state.model!, false);
      layout = scaleCover(base, art.widthMM ?? base.widthMM, art.heightMM ?? base.heightMM);
      if (!entry) note(`${art.name}: tamanho não reconhecido. Encaixei no modelo selecionado; confira as dobras.`, 'warn');
    }
    if (state.model && layout.closure !== state.model.closure) {
      note(`As guias indicam ${closureLabel(layout.closure)}, mas o modelo selecionado é ${closureLabel(state.model.closure)}.`, 'warn');
    }
    state.capa = { art, layout };
  } else {
    if (!layout) {
      const ie = relatedEntry('interna', state.model);
      if (ie) {
        layout = scaleCover(coverFromEntry(ie, true), art.widthMM ?? ie.widthMM, art.heightMM ?? ie.heightMM);
        if (!entry) note(`${art.name}: tamanho não reconhecido; encaixei na interna de ${modelLabel(ie)}.`, 'warn');
      } else {
        const ext = state.capa.layout ?? coverFromEntry(state.model!, false);
        const x0 = ext.panels[0].x0, x1 = ext.panels[ext.panels.length - 1].x1;
        const base: CoverLayout = { ...ext, widthMM: x1 - x0, heightMM: ext.bottom - ext.top - 10, top: 0, bottom: ext.bottom - ext.top - 10,
          panels: ext.panels.map(p => ({ ...p, x0: x1 - p.x1, x1: x1 - p.x0 })).reverse() };
        layout = scaleCover(base, art.widthMM ?? base.widthMM, art.heightMM ?? base.heightMM);
        note(`${art.name}: sem modelo de interna para este tamanho; encaixe aproximado.`, 'warn');
      }
    }
    state.interna = { art, layout };
  }
}

function handleLuva(art: LoadedArt) {
  let layout: LuvaLayout | null = null;
  if (art.widthMM && art.heightMM && art.guidesV.length >= 4 && art.guidesH.length >= 2) {
    try { layout = parseLuva(art.widthMM, art.heightMM, art.guidesV, art.guidesH); note(`${art.name}: guias da luva lidas.`); }
    catch (e) { note(`${art.name}: ${(e as Error).message}`, 'warn'); }
  }
  if (!layout) {
    const e = art.widthMM && art.heightMM ? findByDims('luva', art.widthMM, art.heightMM) : relatedEntry('luva', state.model);
    const base = e ?? relatedEntry('luva', state.model);
    if (!base) throw new Error('Não encontrei um modelo de luva para este tamanho.');
    const l = parseLuva(base.widthMM, base.heightMM, base.guidesV, base.guidesH);
    const w = art.widthMM ?? l.widthMM, h = art.heightMM ?? l.heightMM;
    const sx = w / l.widthMM, sy = h / l.heightMM;
    layout = { widthMM: w, heightMM: h, face1: [l.face1[0] * sx, l.face1[1] * sx], fundo: [l.fundo[0] * sx, l.fundo[1] * sx], face2: [l.face2[0] * sx, l.face2[1] * sx], top: l.top * sy, bottom: l.bottom * sy };
    note(`${art.name}: luva encaixada no modelo ${base.size}${base.garra ? ` ${base.garra}mm` : ''}.`, e ? 'info' : 'warn');
  }
  state.luva = { art, layout };
  chkLuva.disabled = false;
  chkLuva.checked = true;
}

$('emptyPick').addEventListener('click', () => ($('fileCapa') as HTMLInputElement).click());
for (const [id, part] of [['fileCapa', 'capa'], ['fileInterna', 'interna'], ['fileLuva', 'luva']] as const) {
  $<HTMLInputElement>(id).addEventListener('change', ev => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (f) onFile(part, f);
  });
}

// arrastar e soltar na área 3D vai para a capa
viewport.addEventListener('dragover', e => { e.preventDefault(); viewport.classList.add('dragging'); });
viewport.addEventListener('dragleave', () => viewport.classList.remove('dragging'));
viewport.addEventListener('drop', e => {
  e.preventDefault();
  viewport.classList.remove('dragging');
  const f = e.dataTransfer?.files?.[0];
  if (f) onFile(/interna/i.test(f.name) ? 'interna' : /luva/i.test(f.name) ? 'luva' : 'capa', f);
});

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-remove]')) {
  b.addEventListener('click', () => {
    const part = b.dataset.remove as Part;
    removeFile(part);
    $<HTMLInputElement>(fileInputs[part]).focus();
  });
}

for (const d of document.querySelectorAll<HTMLElement>('.drop')) {
  d.addEventListener('dragenter', () => d.classList.add('over'));
  d.addEventListener('dragleave', () => d.classList.remove('over'));
  d.addEventListener('drop', () => d.classList.remove('over'));
}

selSize.addEventListener('change', () => pick(selSize.value, selGarra.value, selClosure.value as ClosureKind, selVariant.value as VariantKind));
selGarra.addEventListener('change', () => pick(selSize.value, selGarra.value, selClosure.value as ClosureKind, selVariant.value as VariantKind));
selClosure.addEventListener('change', () => pick(selSize.value, selGarra.value, selClosure.value as ClosureKind, selVariant.value as VariantKind));
selVariant.addEventListener('change', () => pick(selSize.value, selGarra.value, 'magnetico', selVariant.value as VariantKind));
chkRings.addEventListener('change', () => rebuild());
chkLuva.addEventListener('change', () => {
  if (!chkLuva.checked) chkInside.checked = false; // sem luva na cena, o binder não está dentro dela
  syncInsideAvailability();
  rebuild(true);
});
chkInside.addEventListener('change', () => animateInside(chkInside.checked));
rngOpen.addEventListener('input', () => {
  const v = Number(rngOpen.value) / 100;
  newAnim();
  if (luva) {
    // trecho inicial: sai da luva (fechado); depois abre
    if (v < LUVA_SPLIT) { state.open = 0; state.slide = 1 - v / LUVA_SPLIT; }
    else { state.slide = 0; state.open = (v - LUVA_SPLIT) / (1 - LUVA_SPLIT); }
    chkInside.checked = state.slide > 0.5;
  } else {
    state.slide = 0;
    state.open = v;
  }
  applyPose();
});
document.querySelector<HTMLButtonElement>('[data-luva]')?.addEventListener('click', () => {
  chkInside.checked = true;
  animateInside(true);
});
$('btnFit').addEventListener('click', fit);
// ---------- exportar imagem ----------
const shotMenu = $('shotMenu'), btnShot = $('btnShot');
const shot = { fmt: 'png' as 'png' | 'jpeg', bg: 'transparent' as 'transparent' | 'screen' | 'white' };
function syncShot() {
  for (const b of $('shotFmt').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.v === shot.fmt));
  if (shot.fmt === 'jpeg' && shot.bg === 'transparent') shot.bg = 'white';
  for (const b of $('shotBg').querySelectorAll<HTMLButtonElement>('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.v === shot.bg));
    b.disabled = b.dataset.v === 'transparent' && shot.fmt === 'jpeg';
    b.title = b.disabled ? 'JPEG não tem transparência' : '';
  }
}
$('shotFmt').addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button'); if (!b) return;
  shot.fmt = b.dataset.v as typeof shot.fmt; syncShot();
});
$('shotBg').addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button'); if (!b || b.disabled) return;
  shot.bg = b.dataset.v as typeof shot.bg; syncShot();
});
syncShot();
function toggleShot(open = shotMenu.hidden) {
  shotMenu.hidden = !open;
  btnShot.setAttribute('aria-expanded', String(open));
}
btnShot.addEventListener('click', () => toggleShot());
document.addEventListener('pointerdown', e => {
  if (!shotMenu.hidden && !(e.target as HTMLElement).closest('.shot-wrap')) toggleShot(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !shotMenu.hidden) { toggleShot(false); btnShot.focus(); } });

const slug = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function shotName(ext: string) {
  const e = state.model;
  const d = new Date(), p2 = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const parts = ['binder', e?.size, e?.garra ? `${e.garra}mm` : '', e ? closureLabel(e.closure) : '', e?.variant ?? '',
    state.open >= 0.99 ? 'aberto' : state.open > 0.01 ? 'abas-abertas' : 'fechado', stamp];
  return parts.filter(Boolean).map(v => slug(String(v))).join('-') + '.' + ext;
}

/** renderiza recortado no binder (e na sombra), com o lado maior = long px */
function renderShot(long: number, withShadow: boolean): HTMLCanvasElement {
  // pontos a enquadrar: cantos do modelo e, com sombra, a projeção deles no chão
  const box = new THREE.Box3().setFromObject(stage);
  const pts: THREE.Vector3[] = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) pts.push(new THREE.Vector3(x, y, z));
  if (withShadow) {
    const dir = new THREE.Vector3().subVectors(sun.target.position, sun.position).normalize();
    const gy = ground.position.y;
    if (dir.y < -1e-3) for (const c of pts.slice()) pts.push(c.clone().addScaledVector(dir, (gy - c.y) / dir.y));
  }
  const cam = camera.clone();
  cam.clearViewOffset();
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    const v = p.clone().project(cam);
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
  }
  const FH = 1000, FW = FH * cam.aspect;
  let cx = (x0 + 1) / 2 * FW, cw = (x1 - x0) / 2 * FW;
  let cy = (1 - y1) / 2 * FH, ch = (y1 - y0) / 2 * FH;
  const m = Math.max(cw, ch) * 0.06; // margem
  cx -= m; cy -= m; cw += 2 * m; ch += 2 * m;
  const maxDim = Math.min(renderer.capabilities.maxTextureSize, 8192);
  const L = Math.min(long, maxDim);
  const k = L / Math.max(cw, ch);
  const ow = Math.max(1, Math.round(cw * k)), oh = Math.max(1, Math.round(ch * k));
  cam.setViewOffset(FW * k, FH * k, cx * k, cy * k, ow, oh);
  cam.updateProjectionMatrix();

  const prevSize = renderer.getSize(new THREE.Vector2()), prevRatio = renderer.getPixelRatio();
  const prevGround = ground.visible;
  ground.visible = withShadow;
  renderer.setPixelRatio(1);
  renderer.setSize(ow, oh, false);
  renderer.render(scene, cam);
  const out = document.createElement('canvas');
  out.width = ow; out.height = oh;
  const ctx = out.getContext('2d')!;
  if (shot.bg !== 'transparent') {
    ctx.fillStyle = shot.bg === 'white' ? '#ffffff' : getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#eef0f2';
    ctx.fillRect(0, 0, ow, oh);
  }
  ctx.drawImage(renderer.domElement, 0, 0);
  ground.visible = prevGround;
  renderer.setPixelRatio(prevRatio);
  renderer.setSize(prevSize.x, prevSize.y, false);
  renderer.render(scene, camera);
  return out;
}

$('shotGo').addEventListener('click', () => {
  const out = renderShot(Number(($('shotSize') as HTMLSelectElement).value), ($('shotShadow') as HTMLInputElement).checked);
  const type = shot.fmt === 'png' ? 'image/png' : 'image/jpeg';
  out.toBlob(blob => {
    if (!blob) { note('Não foi possível gerar a imagem.', 'warn'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.download = shotName(shot.fmt === 'png' ? 'png' : 'jpg');
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    note(`Imagem exportada: ${a.download} (${out.width}×${out.height}).`);
  }, type, 0.92);
  toggleShot(false);
});
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-open]')) {
  b.addEventListener('click', () => {
    animateOpen(Number(b.dataset.open));
  });
}

renderer.setAnimationLoop(() => {
  controls.update();
  followLight();
  updateNear();
  renderer.render(scene, camera);
});

// expõe para testes automatizados
(window as any).__binder = {
  state, setModel, catalog, onFile, scene,
  view(az: number, el: number, dist = 1) {
    const t = controls.target, r = camera.position.distanceTo(t) * dist;
    const a = az * Math.PI / 180, e = el * Math.PI / 180;
    camera.position.set(t.x + r * Math.cos(e) * Math.sin(a), t.y + r * Math.sin(e), t.z + r * Math.cos(e) * Math.cos(a));
    camera.lookAt(t);
  },
  /** posiciona a câmera olhando para um ponto do mundo (para testes de detalhe) */
  aim(target: [number, number, number], offset: [number, number, number]) {
    controls.target.set(...target);
    camera.position.set(target[0] + offset[0], target[1] + offset[1], target[2] + offset[2]);
    camera.lookAt(controls.target);
  },
  binderBox() {
    if (!binder) return null;
    const b = new THREE.Box3().setFromObject(binder.root);
    return [b.min.toArray(), b.max.toArray()];
  },
  /** caixas (mundo) de cada placa, para testes de encaixe */
  parts() {
    if (!binder) return null;
    const out: Record<string, number[][]> = {};
    binder.root.traverse(o => { if (o.name) { const b = new THREE.Box3().setFromObject(o); out[o.name] = [b.min.toArray(), b.max.toArray()]; } });
    return out;
  },
  renderShot(long: number, shadow = true, fmt: 'png' | 'jpeg' = 'png', bg: 'transparent' | 'screen' | 'white' = 'transparent') {
    shot.fmt = fmt; shot.bg = bg; syncShot();
    return renderShot(long, shadow).toDataURL(fmt === 'png' ? 'image/png' : 'image/jpeg');
  },
  shotName,
  luvaBox() {
    if (!luva) return null;
    const b = new THREE.Box3().setFromObject(luva.root);
    return [b.min.toArray(), b.max.toArray()];
  },
};

setModel(capaModels.find(e => e.size === 'A5' && e.closure === 'magnetico') ?? capaModels[0]);
