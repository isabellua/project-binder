// Interpreta as guias de um arquivo (em mm) e descobre as faixas da planificação.
import catalogData from './catalog.json';

export type Part = 'capa' | 'interna' | 'luva';
export type Closure = 'simples' | 'magnetico' | 'aba-frontal';
export type Role = 'contracapa' | 'lombada' | 'capa' | 'orelhaOculta' | 'orelhaParede' | 'parede' | 'aba';

export interface CatalogEntry {
  id: string;
  file: string;
  part: Part;
  size: string;
  garra: number | null;
  closure: Closure | null;
  variant: string | null;
  widthMM: number;
  heightMM: number;
  guidesV: number[];
  guidesH: number[];
}

export const catalog = catalogData as CatalogEntry[];

export interface Panel { role: Role; x0: number; x1: number }

export interface CoverLayout {
  widthMM: number;
  heightMM: number;
  top: number;
  bottom: number;
  panels: Panel[]; // na ordem do arquivo (esquerda -> direita)
  closure: Closure;
}

export interface LuvaLayout {
  widthMM: number;
  heightMM: number;
  face1: [number, number];
  fundo: [number, number];
  face2: [number, number];
  top: number;
  bottom: number;
}

/** Vinco entre placas: intervalos de até este tamanho entre guias. */
const MAX_GAP = 4.5;

function cleanGuides(guides: number[], max: number): number[] {
  const g = guides.filter(x => x >= -0.5 && x <= max + 0.5).map(x => Math.min(max, Math.max(0, x))).sort((a, b) => a - b);
  const out: number[] = [];
  for (const x of g) if (!out.length || x - out[out.length - 1] > 0.5) out.push(x);
  return out;
}

/**
 * Agrupa as guias em placas. Intervalos <= 4,5 mm são vincos; guias no meio de
 * uma placa (ex.: guia central) são ignoradas porque as placas são unidas até o próximo vinco.
 */
export function parseCover(widthMM: number, heightMM: number, guidesV: number[], guidesH: number[], mirrored = false): CoverLayout {
  const v = cleanGuides(guidesV, widthMM);
  if (v.length < 4) throw new Error('O arquivo não tem guias verticais suficientes.');
  // Arquivos que começam/terminam direto num vinco (sem guia na borda): usa a borda do documento.
  if (v[1] - v[0] <= MAX_GAP && v[0] > MAX_GAP) v.unshift(0);
  if (v[v.length - 1] - v[v.length - 2] <= MAX_GAP && widthMM - v[v.length - 1] > MAX_GAP) v.push(widthMM);
  const groups: [number, number][] = [];
  let start = v[0];
  for (let i = 1; i < v.length; i++) {
    const w = v[i] - v[i - 1];
    if (w <= MAX_GAP) {
      groups.push([start, v[i - 1]]);
      start = v[i];
    }
  }
  groups.push([start, v[v.length - 1]]);

  const ordered = mirrored ? [...groups].reverse() : groups;
  let roles: Role[];
  let closure: Closure;
  if (ordered.length === 3) {
    roles = ['contracapa', 'lombada', 'capa'];
    closure = 'simples';
  } else if (ordered.length === 5) {
    const w = ordered.map(g => g[1] - g[0]);
    if (Math.abs(w[0] - w[4]) < 3) {
      roles = ['orelhaOculta', 'contracapa', 'lombada', 'capa', 'orelhaParede'];
      closure = 'magnetico';
    } else {
      roles = ['aba', 'parede', 'contracapa', 'lombada', 'capa'];
      closure = 'aba-frontal';
    }
  } else {
    throw new Error(`Encontrei ${groups.length} faixas entre as guias; esperava 3 (simples) ou 5 (magnético).`);
  }
  const panels = ordered.map((g, i) => ({ role: roles[i], x0: g[0], x1: g[1] }));
  if (mirrored) panels.reverse(); // volta para a ordem do arquivo

  const h = cleanGuides(guidesH, heightMM);
  let top = 0, bottom = heightMM;
  if (h.length >= 2) { top = h[0]; bottom = h[h.length - 1]; }
  else if (h.length === 1) { top = h[0] < heightMM / 2 ? h[0] : 0; bottom = h[0] < heightMM / 2 ? heightMM - h[0] : h[0]; }
  else if (!mirrored) { top = v[0]; bottom = heightMM - v[0]; } // sem guias horizontais: assume margem igual à lateral

  return { widthMM, heightMM, top, bottom, panels, closure };
}

export function parseLuva(widthMM: number, heightMM: number, guidesV: number[], guidesH: number[]): LuvaLayout {
  const v = cleanGuides(guidesV, widthMM);
  const h = cleanGuides(guidesH, heightMM);
  if (v.length < 4 || h.length < 2) throw new Error('A luva precisa de 4 guias verticais e 2 horizontais.');
  return {
    widthMM, heightMM,
    face1: [v[0], v[1]], fundo: [v[1], v[2]], face2: [v[2], v[3]],
    top: h[0], bottom: h[h.length - 1],
  };
}

export function findByDims(part: Part, w: number, h: number, tol = 2.5): CatalogEntry | undefined {
  let best: CatalogEntry | undefined, bestD = Infinity;
  for (const e of catalog) {
    if (e.part !== part) continue;
    const d = Math.abs(e.widthMM - w) + Math.abs(e.heightMM - h);
    if (Math.abs(e.widthMM - w) <= tol && Math.abs(e.heightMM - h) <= tol && d < bestD) { best = e; bestD = d; }
  }
  return best;
}

export function findByAspect(part: Part, aspect: number, tol = 0.01): CatalogEntry[] {
  return catalog.filter(e => e.part === part && Math.abs(e.widthMM / e.heightMM - aspect) / aspect < tol);
}

export interface RingSpec { type: 'O' | 'D'; diameter: number; counts: number[] }

/** Argolas por tamanho/garra, conforme tabela da loja. Posições ao longo da altura são provisórias. */
export function ringSpec(size: string, garra: number | null): RingSpec {
  const d = garra ?? 30;
  if (size === 'A8') return { type: 'O', diameter: 20, counts: [3] };
  if (size === 'A5') return { type: 'O', diameter: d, counts: [6] };
  if (size === 'A5 WIDE') {
    if (d === 30) return { type: 'O', diameter: d, counts: [6] };
    return { type: 'D', diameter: d, counts: d === 65 ? [2] : [3] };
  }
  if (size === 'A5 EXTRA WIDE') return { type: 'D', diameter: d, counts: d === 65 ? [2] : [3] };
  if (size === 'A4') return { type: 'D', diameter: d, counts: [3] }; // A4: só 3 argolas (o de 4 do STEP foi teste)
  return { type: 'D', diameter: d, counts: [4, 3] }; // A4 WIDE
}

export function closureLabel(c: Closure | null): string {
  return c === 'simples' ? 'Fechamento simples' : c === 'aba-frontal' ? 'Magnético · aba frontal' : 'Magnético';
}
