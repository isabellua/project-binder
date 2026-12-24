// Monta o binder e a luva em 3D a partir da planificação (unidades: mm).
import * as THREE from 'three';
import type { CoverLayout, LuvaLayout, Panel, RingSpec, Role } from './layout';

export const BOARD = 2; // espessura do papelão (mm)
const PAPER = '#f3efe6';
const PX_PER_MM = 4;

export interface Art { canvas: HTMLCanvasElement; layout: CoverLayout }

interface Hinge { group: THREE.Group; sign: number; kind: 'spine' | 'outer' | 'inner'; }
interface RoleGroup { group: THREE.Group; pivot: number; pivotZ: number; start: number }

export interface BinderModel {
  root: THREE.Group;
  setOpen(t: number): void;
  closedSize: { spine: number; length: number; height: number };
  dispose(): void;
}

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

function makeTexture(c: HTMLCanvasElement, aniso: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Texto dos gabaritos: mesmo peso e tamanho em todas as faixas; faixas estreitas escrevem na vertical. */
function drawLabel(g: CanvasRenderingContext2D, text: string, cx: number, cy: number, w: number, h: number, fs: number, vertical: boolean) {
  g.save();
  g.translate(cx, cy);
  if (vertical) g.rotate(-Math.PI / 2);
  g.fillStyle = '#3a2a2f';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const room = (vertical ? h : w) * 0.88;
  const set = (size: number) => {
    g.font = `700 ${size}px system-ui, sans-serif`;
    (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${size * 0.08}px`;
  };
  set(fs);
  const tw = g.measureText(text).width;
  if (tw > room) set(fs * room / tw); // não cabe: reduz só esta faixa
  g.fillText(text, 0, 0);
  g.restore();
}

/** Desenha o "gabarito" quando ainda não há arquivo: cada faixa com o nome. */
export function placeholderCover(l: CoverLayout, interna = false): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.round(l.widthMM * PX_PER_MM);
  c.height = Math.round(l.heightMM * PX_PER_MM);
  const g = c.getContext('2d')!;
  g.scale(PX_PER_MM, PX_PER_MM);
  g.fillStyle = interna ? '#f6e7ee' : '#d9d2c3';
  g.fillRect(0, 0, l.widthMM, l.heightMM);
  const colors: Record<Role, string> = {
    capa: '#f2b8c6', contracapa: '#b9d3ee', lombada: '#f7e38a', orelhaOculta: '#cfc6e8',
    orelhaParede: '#a8dcc0', parede: '#a8dcc0', aba: '#f5c49a',
  };
  const names: Record<Role, string> = {
    capa: 'CAPA', contracapa: 'CONTRACAPA', lombada: 'LOMBADA', orelhaOculta: 'ORELHA INTERNA',
    orelhaParede: 'ORELHA EXTERNA', parede: 'ORELHA LATERAL', aba: 'ORELHA FRONTAL',
  };
  const fs = Math.max(5, Math.min(10, (l.bottom - l.top) / 24));
  for (const p of l.panels) {
    g.fillStyle = interna ? '#fff7fa' : colors[p.role];
    g.fillRect(p.x0, l.top, p.x1 - p.x0, l.bottom - l.top);
    // capa e contracapa na horizontal; lombada e orelhas escritas na lateral
    const vertical = (p.role !== 'capa' && p.role !== 'contracapa') || p.x1 - p.x0 < 70;
    drawLabel(g, (interna ? 'INTERNA · ' : '') + names[p.role], (p.x0 + p.x1) / 2, (l.top + l.bottom) / 2, p.x1 - p.x0, l.bottom - l.top, fs, vertical);
  }
  return c;
}

export function placeholderLuva(l: LuvaLayout): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.round(l.widthMM * PX_PER_MM);
  c.height = Math.round(l.heightMM * PX_PER_MM);
  const g = c.getContext('2d')!;
  g.scale(PX_PER_MM, PX_PER_MM);
  g.fillStyle = '#e9d6dd';
  g.fillRect(0, 0, l.widthMM, l.heightMM);
  const parts: [[number, number], string, string][] = [[l.face1, '#c9b3e6', 'FACE FRONTAL'], [l.fundo, '#f7e38a', 'FUNDO'], [l.face2, '#b9d3ee', 'FACE TRASEIRA']];
  const fs = Math.max(5, Math.min(10, (l.bottom - l.top) / 24));
  for (const [[a, b], col, name] of parts) {
    g.fillStyle = col;
    g.fillRect(a, l.top, b - a, l.bottom - l.top);
    drawLabel(g, `LUVA · ${name}`, (a + b) / 2, (l.top + l.bottom) / 2, b - a, l.bottom - l.top, fs, b - a < l.bottom - l.top && b - a < 70);
  }
  return c;
}

/**
 * Binder: corrente de dobradiças a partir da lombada.
 * Lado de fora da placa = +z local, lado de dentro = -z; dobrar = girar em Y.
 */
export function buildBinder(ext: Art, int: Art | null, rings: { spec: RingSpec; count: number } | null, aniso = 8): BinderModel {
  const L = ext.layout;
  const P = L.panels;
  const W = L.widthMM, H = L.heightMM;
  const Hb = L.bottom - L.top;
  const extTex = makeTexture(ext.canvas, aniso);
  const extMat = new THREE.MeshStandardMaterial({ map: extTex, roughness: 0.6, metalness: 0 });
  const disposables: { dispose(): void }[] = [extTex, extMat];

  const Li = P.findIndex(p => p.role === 'lombada');

  const root = new THREE.Group();
  const hinges: Hinge[] = [];
  const groupsByRole = new Map<Role, RoleGroup>();
  const paperMat = new THREE.MeshStandardMaterial({ color: PAPER, roughness: 0.85 });
  const hiddenMat = new THREE.MeshBasicMaterial({ visible: false });
  disposables.push(paperMat, hiddenMat);

  /** Placa (ou tira de tecido do vinco) de a até b em x do arquivo, girando em torno de `pivot`. */
  function panelMesh(p: Panel | null, a: number, b: number, pivot: number, pivotZ = 0, thick = BOARD): THREE.Mesh {
    const w = b - a;
    const geo = new THREE.BoxGeometry(w, Hb, thick);
    geo.translate((a + b) / 2 - pivot, 0, -thick / 2 - pivotZ);
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i), ly = pos.getY(i), lz = pos.getZ(i) + pivotZ;
      const nx = nor.getX(i), ny = nor.getY(i), nz = nor.getZ(i);
      const xf = lx + pivot;
      if (nz < -0.5) { // dentro: textura própria da placa
        uv.setXY(i, (xf - a) / w, (ly + Hb / 2) / Hb);
        continue;
      }
      let xi = xf, yi = L.top + (Hb / 2 - ly);
      if (ny > 0.5) yi = L.top + lz;            // borda de cima: margem acima da guia
      else if (ny < -0.5) yi = L.bottom - lz;   // borda de baixo
      else if (nx > 0.5) xi = xf - lz;          // borda lateral
      else if (nx < -0.5) xi = xf + lz;
      uv.setXY(i, xi / W, 1 - yi / H);
    }
    let inMat: THREE.Material = paperMat;
    if (p) {
      const inTex = makeTexture(insideCanvas(p, a, b), aniso);
      inMat = new THREE.MeshStandardMaterial({ map: inTex, roughness: 0.8 });
      disposables.push(inTex, inMat);
    }
    disposables.push(geo);
    // ordem dos grupos do BoxGeometry: +x, -x, +y, -y, +z, -z
    // pontas da placa: na dobradiça ficam dentro da fita (por fora) e do forro (por dentro), então
    // não são desenhadas (senão vazam como fio claro na emenda); nas pontas livres, a arte
    const freeA = !p || p === P[0], freeB = !p || p === P[P.length - 1];
    const k = p ? P.indexOf(p) : -1;
    const ribA = k > 0 && p!.x0 - P[k - 1].x1 > 0.1, ribB = k >= 0 && k < P.length - 1 && P[k + 1].x0 - p!.x1 > 0.1;
    const endA = freeA ? extMat : ribA ? hiddenMat : paperMat, endB = freeB ? extMat : ribB ? hiddenMat : paperMat;
    const mesh = new THREE.Mesh(geo, [endB, endA, extMat, extMat, extMat, inMat]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = p?.role ?? '';
    return mesh;
  }

  /** Lado de dentro: dobra da margem (turn-in) + impressão interna por cima. */
  function insideCanvas(p: Panel, a: number, b: number): HTMLCanvasElement {
    const w = b - a;
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(w * PX_PER_MM));
    c.height = Math.max(2, Math.round(Hb * PX_PER_MM));
    const g = c.getContext('2d')!;
    g.scale(PX_PER_MM, PX_PER_MM);
    g.fillStyle = PAPER;
    g.fillRect(0, 0, w, Hb);
    const s = ext.canvas.width / W; // px por mm do arquivo
    const turnT = Math.max(0, L.top - BOARD), turnB = Math.max(0, H - L.bottom - BOARD);
    const drawFlipped = (sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number, fx: boolean, fy: boolean) => {
      if (sw <= 0 || sh <= 0) return;
      g.save();
      g.translate(dx + (fx ? dw : 0), dy + (fy ? dh : 0));
      g.scale(fx ? -1 : 1, fy ? -1 : 1);
      g.drawImage(ext.canvas, sx * s, sy * s, sw * s, sh * s, 0, 0, dw, dh);
      g.restore();
    };
    // margens de cima/baixo dobradas para dentro
    drawFlipped(a, L.top - BOARD - turnT, w, turnT, 0, 0, w, turnT, false, true);
    drawFlipped(a, L.bottom + BOARD, w, turnB, 0, Hb - turnB, w, turnB, false, true);
    // pontas livres (sem dobradiça)
    if (p === P[0]) { const t = Math.max(0, p.x0 - BOARD); drawFlipped(p.x0 - BOARD - t, L.top, t, Hb, 0, 0, t, Hb, true, false); }
    if (p === P[P.length - 1]) { const t = Math.max(0, W - p.x1 - BOARD); drawFlipped(p.x1 + BOARD, L.top, t, Hb, w - t, 0, t, Hb, true, false); }

    if (int) {
      const ip = int.layout.panels.find(q => q.role === p.role);
      if (ip) {
        const IW = int.layout.widthMM, IH = int.layout.heightMM;
        const si = int.canvas.width / IW;
        const pc = (p.x0 + p.x1) / 2, ic = (ip.x0 + ip.x1) / 2;
        // interna é vista por dentro: espelhada em x. Destino [a,b] -> origem [ic-(b-pc), ic-(a-pc)]
        let sx0 = ic - (b - pc), sx1 = ic - (a - pc);
        let dx0 = 0, dx1 = w;
        if (sx0 < 0) { dx1 -= -sx0; sx0 = 0; }
        if (sx1 > IW) { dx0 += sx1 - IW; sx1 = IW; }
        const dy = Hb / 2 - IH / 2;
        let sy0 = 0, sy1 = IH, dy0 = dy, dy1 = dy + IH;
        if (dy0 < 0) { sy0 -= dy0; dy0 = 0; }
        if (dy1 > Hb) { sy1 -= dy1 - Hb; dy1 = Hb; }
        if (sx1 > sx0 && sy1 > sy0) {
          g.save();
          g.translate(dx1, dy0);
          g.scale(-1, 1);
          g.drawImage(int.canvas, sx0 * si, sy0 * si, (sx1 - sx0) * si, (sy1 - sy0) * si, 0, 0, dx1 - dx0, dy1 - dy0);
          g.restore();
        }
      }
    }
    return c;
  }

  /*
   * Cada dobra gira 90° em torno de um eixo calculado para levar a placa da posição
   * planificada até a posição exata em que ela fica no binder fechado:
   * - capa/contracapa: face interna encostada na ponta da lombada;
   * - orelha oculta: dobra por fora das pontas das capas, encostada nelas, rente à face
   *   externa da contracapa;
   * - orelha parede (magnético): fecha por cima da orelha oculta, rente à face externa da capa;
   *   como tem a largura da lombada, não alcança a face externa da contracapa e deixa um vão
   *   na quina da contracapa (como no binder real);
   * - parede (aba frontal): por fora das pontas das capas, cobrindo a ponta da capa até a quina;
   *   o tecido do vinco fecha a quina do seu lado;
   * - aba frontal: contorna a ponta da parede e deita sobre a face externa da capa.
   * Coordenadas "u" = x no sentido de crescimento da corrente; z = 0 na face externa.
   */
  type Fold = 'wrap' | 'wall' | 'over';
  const foldOf = (r: Role): Fold =>
    r === 'parede' ? 'wall' : r === 'orelhaParede' ? 'over' : 'wrap';
  const order = (r: Role): Hinge['kind'] =>
    r === 'capa' || r === 'contracapa' ? 'spine' : r === 'orelhaParede' || r === 'aba' ? 'outer' : 'inner';
  /** ponto (u,z) do canto externo inicial da placa filha quando fechada, relativo à ponta da mãe */
  const closedCorner: Record<Fold, [number, number]> = {
    wrap: [BOARD, 0], wall: [BOARD, -2 * BOARD], over: [2 * BOARD, 0],
  };

  /** fita do vinco: p0 (ponta da mãe) -> m (dobra, fixa na mãe) -> início da filha */
  interface Ribbon { parent: THREE.Group; child: THREE.Group; p0: [number, number]; m: [number, number]; q: [number, number]; dir: number; geo: THREE.BufferGeometry; geoIn: THREE.BufferGeometry; x0: number; x2: number; lo: number; hi: number }
  const ribbons: Ribbon[] = [];
  const ribbonMat = new THREE.MeshStandardMaterial({ map: extTex, roughness: 0.65, side: THREE.DoubleSide });
  // fita vista por fora: arte externa; por dentro: impressão interna (ou papel)
  const ribbonOut = new THREE.MeshStandardMaterial({ map: extTex, roughness: 0.65, side: THREE.FrontSide });
  disposables.push(ribbonMat, ribbonOut);

  const spine = new THREE.Group();
  const spinePivot = P[Li].x0;
  spine.add(panelMesh(P[Li], P[Li].x0, P[Li].x1, spinePivot));
  root.add(spine);
  groupsByRole.set('lombada', { group: spine, pivot: spinePivot, pivotZ: 0, start: P[Li].x0 });

  for (const dir of [1, -1] as const) {
    let parent = spine, parentPivot = spinePivot, parentPivotZ = 0;
    for (let k = Li + dir; k >= 0 && k < P.length; k += dir) {
      const par = P[k - dir], ch = P[k];
      const parEnd = dir > 0 ? par.x1 : par.x0;
      const chStart = dir > 0 ? ch.x0 : ch.x1;
      // eixo de rotação: resolve c + R(p - c) = p' para a rotação de 90° (em u)
      const eu = dir * parEnd, cu = dir * chStart;
      const [du, dz] = closedCorner[foldOf(ch.role)];
      const tx = eu + du, tz = dz;           // p' (fechado)
      const dX = tx, dZ = tz + cu;           // p' - R p, com p = (cu, 0) e R(u,z) = (z, -u)
      const pivotU = (dX + dZ) / 2, pivotZ = (dZ - dX) / 2;
      const pivot = dir * pivotU;
      const g = new THREE.Group();
      g.position.set(pivot - parentPivot, 0, pivotZ - parentPivotZ);
      parent.add(g);
      g.add(panelMesh(ch, ch.x0, ch.x1, pivot, pivotZ));
      // fita de tecido do vinco: liga a ponta da mãe ao início da filha em qualquer ângulo
      const [ga, gb] = dir > 0 ? [par.x1, ch.x0] : [ch.x1, par.x0];
      if (gb - ga > 0.1) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(new Array(48).fill(0), 3));
        const ua = dir > 0 ? ga : gb, ub = dir > 0 ? gb : ga; // ua = lado da mãe
        const um = (ua + ub) / 2;
        const vt = 1 - L.top / H, vb = 1 - L.bottom / H;
        // vértices: topo p0, m, p1; base p0, m, p1
        // + tampas de topo e base (p0, m, p1, p1', p0'): fecham o vão de 2mm na quina
        const capUv = new Array(10).fill(0).flatMap((_, i) => [um / W, i < 5 ? vt : vb]);
        geo.setAttribute('uv', new THREE.Float32BufferAttribute([ua / W, vt, um / W, vt, ub / W, vt, ua / W, vb, um / W, vb, ub / W, vb, ...capUv], 2));
        // ordem dos triângulos: face da frente para fora (depende do lado da corrente)
        const stripOut = dir > 0 ? [0, 4, 1, 0, 3, 4, 1, 5, 2, 1, 4, 5] : [0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4];
        const stripIn = [stripOut[0], stripOut[2], stripOut[1], stripOut[3], stripOut[5], stripOut[4], stripOut[6], stripOut[8], stripOut[7], stripOut[9], stripOut[11], stripOut[10]];
        geo.setIndex([...stripOut, 6, 7, 8, 6, 8, 9, 6, 9, 10, 11, 13, 12, 11, 14, 13, 11, 15, 14]);
        geo.addGroup(0, 12, 0);
        geo.addGroup(12, 18, 1);
        const mesh = new THREE.Mesh(geo, [ribbonOut, ribbonMat]);
        mesh.castShadow = true;
        // forro de dentro do vinco: rente à face interna das placas. Mesma montagem do lado de
        // dentro das placas (margem externa dobrada + papel + impressão interna só onde ela cobre)
        const geoIn = new THREE.BufferGeometry();
        geoIn.setAttribute('position', new THREE.Float32BufferAttribute(new Array(18).fill(0), 3));
        geoIn.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(12).fill(0), 2));
        geoIn.setIndex(stripIn);
        const OV = 0.5;
        const lo = Math.min(ga, gb) - OV, hi = Math.max(ga, gb) + OV;
        const linTex = makeTexture(insideCanvas({ ...par }, lo, hi), aniso);
        const linMat = new THREE.MeshStandardMaterial({ map: linTex, roughness: 0.8, side: THREE.FrontSide });
        disposables.push(linTex, linMat);
        const meshIn = new THREE.Mesh(geoIn, linMat);
        meshIn.receiveShadow = true;
        parent.add(mesh, meshIn);
        disposables.push(geo, geoIn);
        // na parede a fita dobra na quina da ponta da mãe (fecha a quina rente à parede)
        const mU = foldOf(ch.role) === 'wall' ? BOARD : 0;
        ribbons.push({
          parent, child: g, dir, geo, geoIn,
          // x do arquivo nas pontas da fita (já com o avanço sobre as placas)
          x0: ua - dir * OV, x2: ub + dir * OV, lo, hi,
          p0: [parEnd - parentPivot, -parentPivotZ],
          m: [parEnd + dir * mU - parentPivot, -parentPivotZ],
          q: [chStart - pivot, -pivotZ],
        });
      }
      hinges.push({ group: g, sign: dir, kind: order(ch.role) });
      groupsByRole.set(ch.role, { group: g, pivot, pivotZ, start: chStart });
      parent = g; parentPivot = pivot; parentPivotZ = pivotZ;
    }
  }

  const capa = P[Li + 1], contra = P[Li - 1];
  if (rings) disposables.push(...addRings(rings.spec, rings.count, Hb, groupsByRole, P[Li].x1 - P[Li].x0));

  // fechado: capas encostadas nas pontas da lombada, ao longo de -z
  const lo = -BOARD, hi = P[Li].x1 - spinePivot + BOARD;
  const spineW = hi - lo;
  const length = capa.x1 - capa.x0;
  void contra;

  function updateRibbons() {
    const o = 0.12, h = Hb / 2;
    for (const rb of ribbons) {
      const a = rb.child.rotation.y, cs = Math.cos(a), sn = Math.sin(a);
      const [qx, qz] = rb.q;
      const pts: [number, number][] = [
        rb.p0, rb.m,
        [rb.child.position.x + qx * cs + qz * sn, rb.child.position.z - qx * sn + qz * cs],
      ];
      // a fita avança 0.5mm sobre cada placa: sem fresta na emenda em ângulos rasantes
      const ov = 0.5; // igual a OV da criação
      const unit = (a: [number, number], b: [number, number]): [number, number] | null => {
        const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
        return l < 1e-6 ? null : [dx / l, dz / l];
      };
      const tA = unit(pts[0], pts[1]) ?? unit(pts[0], pts[2]);
      const tB = unit(pts[1], pts[2]) ?? unit(pts[0], pts[2]);
      if (tA) { const m0 = pts[1][0] === pts[0][0] && pts[1][1] === pts[0][1]; pts[0] = [pts[0][0] - tA[0] * ov, pts[0][1] - tA[1] * ov]; if (m0) pts[1] = pts[0]; }
      if (tB) pts[2] = [pts[2][0] + tB[0] * ov, pts[2][1] + tB[1] * ov];
      // normal para fora de cada trecho; no ponto do meio, média dos dois trechos
      const nrm = (i: number, j: number): [number, number] => {
        const dx = pts[j][0] - pts[i][0], dz = pts[j][1] - pts[i][1], len = Math.hypot(dx, dz);
        return len < 1e-6 ? [0, 0] : [rb.dir * -dz / len, rb.dir * dx / len];
      };
      const n01 = nrm(0, 1), n12 = nrm(1, 2);
      const pick = (n: [number, number], alt: [number, number]): [number, number] => (n[0] || n[1] ? n : alt);
      const ns: [number, number][] = [pick(n01, n12), pick([n01[0] + n12[0], n01[1] + n12[1]], n12), pick(n12, n01)];
      // UV proporcional ao comprimento: a arte segue contínua como papel colado, sem pular
      // metade do vão quando o ponto de dobra coincide com a ponta da mãe
      const l01 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
      const l12 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
      const fm = l01 + l12 > 1e-6 ? l01 / (l01 + l12) : 0.5;
      const xs = [rb.x0, rb.x0 + (rb.x2 - rb.x0) * fm, rb.x2];
      const uvO = rb.geo.attributes.uv as THREE.BufferAttribute, uvI = rb.geoIn.attributes.uv as THREE.BufferAttribute;
      const vt = 1 - L.top / H, vb = 1 - L.bottom / H;
      xs.forEach((x, i) => {
        uvO.setXY(i, x / W, vt); uvO.setXY(i + 3, x / W, vb);
        const u = (x - rb.lo) / (rb.hi - rb.lo);
        uvI.setXY(i, u, 1); uvI.setXY(i + 3, u, 0);
      });
      uvO.needsUpdate = true; uvI.needsUpdate = true;
      const pos = rb.geo.attributes.position as THREE.BufferAttribute;
      pts.forEach(([x, z], i) => {
        const [nx, nz] = ns[i], l = Math.hypot(nx, nz) || 1;
        pos.setXYZ(i, x + nx / l * o, h, z + nz / l * o);
        pos.setXYZ(i + 3, x + nx / l * o, -h, z + nz / l * o);
      });
      // tampas: contorno externo + pontos da face interna das pontas (recuados BOARD)
      const nIn = (n: [number, number]): [number, number] => { const l = Math.hypot(n[0], n[1]) || 1; return [n[0] / l, n[1] / l]; };
      const a0 = nIn(ns[0]), a2 = nIn(ns[2]);
      const ring: [number, number][] = [
        pts[0], pts[1], pts[2],
        [pts[2][0] - a2[0] * BOARD, pts[2][1] - a2[1] * BOARD],
        [pts[0][0] - a0[0] * BOARD, pts[0][1] - a0[1] * BOARD],
      ];
      ring.forEach(([x, z], i) => {
        pos.setXYZ(6 + i, x, h, z);
        pos.setXYZ(11 + i, x, -h, z);
      });
      pos.needsUpdate = true;
      rb.geo.computeVertexNormals();
      rb.geo.computeBoundingSphere();
      // forro: mesmo caminho recuado pela espessura (fica rente à face interna e cobre as pontas das placas)
      const posIn = rb.geoIn.attributes.position as THREE.BufferAttribute, di = BOARD + 0.05;
      pts.forEach(([x, z], i) => {
        const [nx, nz] = ns[i], l = Math.hypot(nx, nz) || 1;
        posIn.setXYZ(i, x - nx / l * di, h, z - nz / l * di);
        posIn.setXYZ(i + 3, x - nx / l * di, -h, z - nz / l * di);
      });
      posIn.needsUpdate = true;
      rb.geoIn.computeVertexNormals();
      rb.geoIn.computeBoundingSphere();
    }
  }

  /** t: 0 = fechado, 1 = aberto. Abre de fora para dentro: aba/parede, orelha oculta, capas. */
  function setOpen(t: number) {
    const outer = 1 - smooth(t / 0.18);
    const inner = 1 - smooth((t - 0.18) / 0.18);
    const cover = 1 - smooth((t - 0.36) / 0.64);
    for (const h of hinges) {
      const k = h.kind === 'spine' ? cover : h.kind === 'outer' ? outer : inner;
      h.group.rotation.y = h.sign * (Math.PI / 2) * k;
    }
    updateRibbons();
  }
  setOpen(0);

  // centraliza o binder fechado na origem
  root.position.set(-(lo + hi) / 2, 0, length / 2);

  return {
    root, setOpen,
    closedSize: { spine: spineW, length, height: Hb },
    dispose() { disposables.forEach(d => d.dispose()); },
  };
}

function addRings(spec: RingSpec, count: number, Hb: number, groups: Map<Role, RoleGroup>, spineW: number) {
  const metal = new THREE.MeshStandardMaterial({ color: '#dcdde2', metalness: 1, roughness: 0.22 });
  const out: { dispose(): void }[] = [metal];
  const d = spec.diameter;

  let ys: number[];
  if (spec.type === 'O' && count === 6) {
    // mecanismo de 6 furos (A5): furos a 19-19-70-19-19 mm, como nas fichas do fornecedor
    const gaps = [19, 19, 70, 19, 19];
    const tot = gaps.reduce((a, b) => a + b, 0);
    ys = [-tot / 2];
    for (const g of gaps) ys.push(ys[ys.length - 1] + g);
  } else if (count === 2) ys = [-1, 1].map(k => k * Math.min(40, Hb * 0.2));
  else if (count === 3) { const s = Math.min(108, Hb * 0.3); ys = [-s, 0, s]; }
  else if (count === 4) { const s = Hb >= 280 ? 80 : Hb * 0.24; ys = [-1.5, -0.5, 0.5, 1.5].map(k => k * s); }
  else { ys = Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * (Hb * 0.7) / Math.max(1, count - 1)); }
  const span = Math.max(...ys) - Math.min(...ys);

  const group = new THREE.Group();
  group.name = 'rings';
  if (spec.type === 'O') {
    const g = groups.get('lombada')!;
    const mech = buildORingMechanism(d, ys, span, Hb, metal);
    out.push(...mech.disposables);
    // mecanismo montado em pé no meio da lombada, voltado para dentro (-z)
    mech.group.rotation.y = Math.PI;
    mech.group.position.set(spineW / 2, 0, -BOARD);
    group.add(mech.group);
    g.group.add(group);
  } else {
    const g = groups.get('contracapa')!;
    const mech = buildDRingMechanism(d, ys, Hb, metal);
    out.push(...mech.disposables);
    // perna reta do D a 27 mm do início da contracapa (lado da lombada), como no modelo STEP da garra
    mech.group.rotation.y = Math.PI;           // arco para -x (longe da lombada), altura para -z (dentro)
    mech.group.position.set(-27 - mech.legOffset, 0, -BOARD);
    group.add(mech.group);
    group.position.set(g.start - g.pivot, 0, -g.pivotZ); // referência: início da contracapa, face externa
    g.group.add(group);
  }
  return out;
}

/**
 * Mecanismo de argola D, tirado do STEP "GARRA BINDER A4" (garra de 75 mm): barra de 36 x 16 mm em cúpula
 * (topo reto de 4 mm e laterais em raio 16), pontas arredondadas, arame de 4 mm.
 * Forma do D do STEP: arco de raio 37, cantos de raio 14, trechos retos de 9 (em escala por tamanho).
 * Medidas por tamanho (base, altura total) da tabela PD280-3 do fornecedor; altura interna = garra.
 * Frame local: X atravessa (perna em -X), Y ao longo, Z altura.
 */
function buildDRingMechanism(d: number, ys: number[], Hb: number, metal: THREE.Material) {
  const disposables: { dispose(): void }[] = [];
  const grp = new THREE.Group();
  // tabela do fornecedor (PD280-3-xx/yy): diâmetro interno -> largura da base e altura total
  const PD: [number, number, number][] = [[16, 20, 25], [19, 20, 30], [25, 26, 35], [30, 26, 42], [35, 26, 45], [38, 26, 55], [45, 26, 60], [50, 26, 65], [65, 36, 82], [76, 36, 93]];
  const row = PD.reduce((a, b) => (Math.abs(b[0] - d) < Math.abs(a[0] - d) ? b : a));
  const sc = d / row[0];
  const BW = row[1], Htot = row[2] * sc;
  const BH = BW >= 36 ? 16 : BW * 0.46;        // altura da barra: 16 mm na base de 36 (STEP); proporcional nas outras
  const wr = d >= 50 ? 2 : 1.5;                // raio do arame (4 mm no STEP)
  // 3 argolas: 280 mm (PD280); 4 argolas: 300 mm (STEP)
  const Lb = Math.min(Hb - 20, ys.length === 4 ? 300 : ys.length === 3 ? 280 : Math.max(...ys.map(Math.abs)) * 2 + 60);

  // barra: perfil em cúpula extrudado + pontas em meia cúpula
  const rr = BH, flat = BW / 2 - rr;
  const prof = new THREE.Shape();
  prof.moveTo(-BW / 2, 0);
  prof.absarc(-flat, 0, rr, Math.PI, Math.PI / 2, true);
  prof.lineTo(flat, rr);
  prof.absarc(flat, 0, rr, Math.PI / 2, 0, true);
  prof.lineTo(-BW / 2, 0);
  const Ls = Lb - 2 * rr;
  const bar = new THREE.ExtrudeGeometry(prof, { depth: Ls, bevelEnabled: false, curveSegments: 20 });
  bar.rotateX(Math.PI / 2);
  bar.translate(0, Ls / 2, 0);
  bar.computeVertexNormals();
  const cap = new THREE.SphereGeometry(rr, 24, 10, Math.PI, Math.PI, 0, Math.PI / 2);
  cap.rotateX(Math.PI / 2);
  cap.scale(BW / 2 / rr, 1, 1);
  cap.translate(0, Ls / 2, 0);
  disposables.push(bar, cap);
  const barMesh = new THREE.Mesh(bar, metal);
  barMesh.name = 'ringbar';
  barMesh.castShadow = true;
  grp.add(barMesh);
  for (const rot of [0, Math.PI]) {
    const m = new THREE.Mesh(cap, metal);
    m.rotation.z = rot;
    m.castShadow = true;
    grp.add(m);
  }

  // linha central do D, aberta no topo (onde as duas metades se encontram)
  // D: altura interna = d, topo externo = altura total da tabela; cantos e trechos retos na proporção do STEP
  const R = d / 2 + wr, k = R / 37, rc = 14 * k, st = 9 * k;
  const zb = Htot - wr - 2 * R, xa = 2 * k, xc = xa - st, xl = xc - rc;
  const pts: THREE.Vector3[] = [];
  const P = (x: number, z: number) => pts.push(new THREE.Vector3(x, 0, z));
  const arcPts = (cx: number, cz: number, r: number, a0: number, a1: number, n: number) => {
    for (let i = 0; i <= n; i++) { const t = a0 + (a1 - a0) * (i / n); P(cx + r * Math.cos(t), cz + r * Math.sin(t)); }
  };
  const gapA = 0.6 / R;
  arcPts(xa, zb + R, R, Math.PI / 2 - gapA, -Math.PI / 2, 48);   // arco grande, do topo até a base
  P(xc, zb);                                                     // base reta
  arcPts(xc, zb + rc, rc, -Math.PI / 2, -Math.PI, 12);           // canto inferior
  P(xl, zb + 2 * R - rc);                                        // perna reta
  arcPts(xc, zb + 2 * R - rc, rc, Math.PI, Math.PI / 2, 12);     // canto superior
  P(xa - 0.6, zb + 2 * R);                                       // topo reto até a abertura
  const path = new THREE.CurvePath<THREE.Vector3>();
  for (let i = 1; i < pts.length; i++) if (pts[i].distanceTo(pts[i - 1]) > 1e-6) path.add(new THREE.LineCurve3(pts[i - 1], pts[i]));
  const ring = new THREE.TubeGeometry(path, 220, wr, 12, false);
  disposables.push(ring);
  for (const y of ys) {
    const m = new THREE.Mesh(ring, metal);
    m.position.y = y;
    m.castShadow = true;
    grp.add(m);
  }
  return { group: grp, disposables, legOffset: -xl };
}

/**
 * Mecanismo de argola O (fichário tipo planner): barra cromada em arco, alavancas curvas nas pontas,
 * dois rebites e argolas que saem da costura da barra, abertas no topo.
 * Medidas da ficha LTR216-6-30/20: base 20 mm, comprimento total 226 (interno 216), argola interna 30,
 * externa 34, altura total 36. Frame local: X atravessa a barra, Y ao longo, Z altura (para fora da placa).
 */
function buildORingMechanism(d: number, ys: number[], span: number, Hb: number, metal: THREE.Material) {
  const disposables: { dispose(): void }[] = [];
  const grp = new THREE.Group();
  const W = d <= 20 ? 15 : 20;                 // largura da base
  const Hbar = W * 0.42;                       // altura do arco da barra
  const wire = d <= 20 ? 1.6 : 2;              // espessura do arame da argola
  const Lb = Math.min(Hb - 8, d >= 30 && ys.length === 6 ? 226 : span + 70);
  const lever = 5;                             // cada alavanca ocupa ~5 mm na ponta
  const Li = Lb - 2 * lever;

  // barra: perfil superelíptico (topo achatado, bordas arredondadas) extrudado ao longo de Y
  const prof = new THREE.Shape();
  const N = 28;
  for (let i = 0; i <= N; i++) {
    const t = Math.PI * (i / N);               // 0..π, de +x para -x
    const c = Math.cos(t), sN = Math.sin(t);
    const x = (W / 2) * Math.sign(c) * Math.pow(Math.abs(c), 0.7);
    const z = Hbar * Math.pow(sN, 0.45);
    if (i === 0) prof.moveTo(x, 0); else prof.lineTo(x, z);
  }
  prof.lineTo(-W / 2, 0);
  const bar = new THREE.ExtrudeGeometry(prof, { depth: Li, bevelEnabled: false, curveSegments: 1 });
  bar.rotateX(Math.PI / 2);                    // forma-y -> altura Z, extrusão -> -Y
  bar.translate(0, Li / 2, 0);
  bar.computeVertexNormals();
  const barMesh = new THREE.Mesh(bar, metal);
  barMesh.name = 'ringbar';
  barMesh.castShadow = true;
  grp.add(barMesh);
  disposables.push(bar);

  // alavancas: tira curva que sobe e se abre para fora em cada ponta
  const R = W * 0.5, th = 0.9, t1 = 1.4;
  const lv = new THREE.Shape();
  const u0 = Li / 2 - 3, v0 = Hbar * 0.45;
  const arcPts = (r: number) => Array.from({ length: 13 }, (_, i) => {
    const t = (t1 * i) / 12;
    return [u0 + r * Math.sin(t), v0 + R - r * Math.cos(t)] as [number, number];
  });
  const outer = arcPts(R), inner = arcPts(R - th).reverse();
  outer.forEach(([u, v], i) => (i ? lv.lineTo(u, v) : lv.moveTo(u, v)));
  inner.forEach(([u, v]) => lv.lineTo(u, v));
  lv.closePath();
  const lw = W * 0.72;
  const lev = new THREE.ExtrudeGeometry(lv, { depth: lw, bevelEnabled: true, bevelThickness: 0.3, bevelSize: 0.3, bevelSegments: 2, curveSegments: 1 });
  lev.translate(0, 0, -lw / 2);
  // forma (u, v, extrusão) -> (Y, Z, X)
  lev.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)));
  lev.computeVertexNormals();
  disposables.push(lev);
  for (const sgn of [1, -1]) {
    const m = new THREE.Mesh(lev, metal);
    if (sgn < 0) m.rotation.z = Math.PI;       // espelha para a outra ponta sem inverter normais
    m.castShadow = true;
    grp.add(m);
  }

  // rebites: anel + furo escuro no topo da barra, perto das pontas
  const hole = new THREE.MeshStandardMaterial({ color: '#2a2b2f', metalness: 0.6, roughness: 0.5 });
  const rivet = new THREE.TorusGeometry(2.4, 0.85, 10, 28);
  const disc = new THREE.CircleGeometry(1.8, 24);
  disposables.push(hole, rivet, disc);
  const yR = Math.max(...ys.map(Math.abs)) + (ys.length === 6 ? 13 : 10);
  for (const y of [yR, -yR]) {
    if (Math.abs(y) > Li / 2 - 3) continue;
    const r = new THREE.Mesh(rivet, metal); r.position.set(0, y, Hbar + 0.1);
    const h = new THREE.Mesh(disc, hole); h.position.set(0, y, Hbar + 0.05);
    grp.add(r, h);
  }

  // argolas: círculo no plano XZ, centro acima da barra; abertura fina no topo (onde as metades se encontram)
  const Rr = d / 2 + wire / 2;
  const hc = d / 2 + wire + 2;                 // 30 mm: centro a 19 mm da base, topo a 36
  const gap = 0.5 / Rr;
  // cada argola são duas metades: do ponto onde entra na barra até a abertura no topo
  const zCut = Hbar * 0.5;
  const thC = Math.asin(Math.max(-1, (zCut - hc) / Rr)); // ângulo (negativo) onde a argola some dentro da barra
  const arc = Math.PI / 2 - gap - thC;
  const half = new THREE.TorusGeometry(Rr, wire / 2, 12, 40, arc);
  half.rotateZ(thC);                            // metade direita: de thC até π/2 - gap
  const halfL = half.clone();
  halfL.rotateY(Math.PI);                       // espelho em x: metade esquerda
  for (const h of [half, halfL]) h.rotateX(Math.PI / 2);   // plano XY -> XZ
  disposables.push(half, halfL);
  for (const y of ys) {
    for (const h of [half, halfL]) {
      const m = new THREE.Mesh(h, metal);
      m.position.set(0, y, hc);
      m.castShadow = true;
      grp.add(m);
    }
  }
  return { group: grp, disposables };
}

export interface LuvaModel { root: THREE.Group; size: { w: number; h: number; d: number }; dispose(): void }

export function buildLuva(canvas: HTMLCanvasElement, l: LuvaLayout, aniso = 8): LuvaModel {
  const W = l.widthMM, H = l.heightMM;
  const fw = l.face1[1] - l.face1[0];
  const fh = l.bottom - l.top;
  const D = l.fundo[1] - l.fundo[0];
  const tex = makeTexture(canvas, aniso);
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
  const paper = new THREE.MeshStandardMaterial({ color: PAPER, roughness: 0.85 });
  const rimMat = new THREE.MeshStandardMaterial({ color: PAPER, roughness: 0.9, side: THREE.DoubleSide });
  const root = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const uvOf = (x: number, y: number) => [Math.min(1, Math.max(0, x / W)), Math.min(1, Math.max(0, 1 - y / H))];

  type V = [number, number, number];
  /**
   * Parede da luva como bloco sólido [min,max], sem sobrepor as vizinhas (evita faces coplanares
   * piscando nas quinas). A face externa (eixo/sinal) recebe a arte; o mapeamento vem do retângulo
   * `pts` (cantos na face externa) com as coordenadas da arte `img`.
   */
  function slab(min: V, max: V, axis: 0 | 1 | 2, sign: 1 | -1, pts: V[], img: [number, number][]) {
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const geo = new THREE.BoxGeometry(size[0], size[1], size[2]);
    geo.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const p0 = new THREE.Vector3(...pts[0]), e1 = new THREE.Vector3(...pts[1]).sub(p0), e3 = new THREE.Vector3(...pts[3]).sub(p0);
    const l1 = e1.lengthSq(), l3 = e3.lengthSq();
    const outerGroup = axis * 2 + (sign > 0 ? 0 : 1), innerGroup = axis * 2 + (sign > 0 ? 1 : 0);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    const v = new THREE.Vector3();
    for (const g of geo.groups) {
      if (g.materialIndex !== outerGroup) continue;
      for (let k = g.start; k < g.start + g.count; k++) {
        const i = geo.index!.getX(k);
        v.fromBufferAttribute(pos, i).sub(p0);
        const a = v.dot(e1) / l1, c = v.dot(e3) / l3;
        const ix = img[0][0] + a * (img[1][0] - img[0][0]) + c * (img[3][0] - img[0][0]);
        const iy = img[0][1] + a * (img[1][1] - img[0][1]) + c * (img[3][1] - img[0][1]);
        const [u, w] = uvOf(ix, iy);
        uv.setXY(i, u, w);
      }
    }
    const mats: THREE.Material[] = [rimMat, rimMat, rimMat, rimMat, rimMat, rimMat];
    mats[outerGroup] = mat;
    mats[innerGroup] = paper;
    const mesh = new THREE.Mesh(geo, mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    geos.push(geo);
  }
  const x = D / 2, y = fh / 2, z = fw / 2, t = BOARD;
  const [a1, b1] = l.face1, [af, bf] = l.fundo, [a2, b2] = l.face2;
  const T = l.top, B = l.bottom;
  // faces grandes: altura e profundidade inteiras
  slab([x - t, -y, -z], [x, y, z], 0, 1, [[x, y, z], [x, y, -z], [x, -y, -z], [x, -y, z]], [[a1, T], [b1, T], [b1, B], [a1, B]]);
  slab([-x, -y, -z], [-x + t, y, z], 0, -1, [[-x, y, -z], [-x, y, z], [-x, -y, z], [-x, -y, -z]], [[a2, T], [b2, T], [b2, B], [a2, B]]);
  // topo e base: entre as faces grandes, profundidade inteira
  slab([-x + t, y - t, -z], [x - t, y, z], 1, 1, [[x, y, z], [x, y, -z], [-x, y, -z], [-x, y, z]], [[a1, T], [b1, T], [b1, T - D], [a1, T - D]]);
  slab([-x + t, -y, -z], [x - t, -y + t, z], 1, -1, [[x, -y, z], [x, -y, -z], [-x, -y, -z], [-x, -y, z]], [[a1, B], [b1, B], [b1, B + D], [a1, B + D]]);
  // fundo: entre as faces grandes e entre topo e base
  slab([-x + t, -y + t, -z], [x - t, y - t, -z + t], 2, -1, [[x, y, -z], [-x, y, -z], [-x, -y, -z], [x, -y, -z]], [[af, T], [bf, T], [bf, B], [af, B]]);
  return {
    root, size: { w: fw, h: fh, d: D },
    dispose() { tex.dispose(); mat.dispose(); paper.dispose(); rimMat.dispose(); geos.forEach(g => g.dispose()); },
  };
}
