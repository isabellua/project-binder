// Leitura de PSD/PSB, PDF e imagens no navegador. Nada é enviado para servidor.
import { readPsd } from 'ag-psd';
import * as pdfjs from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

export interface LoadedArt {
  name: string;
  kind: 'psd' | 'pdf' | 'image';
  canvas: HTMLCanvasElement; // já reduzido ao limite de textura
  widthMM: number | null;    // null quando o arquivo não informa (PNG/JPG sem dpi confiável)
  heightMM: number | null;
  guidesV: number[];         // mm
  guidesH: number[];
  cmyk: boolean;
}

let maxTex = 8192;
export function setMaxTextureSize(n: number) { maxTex = Math.min(8192, n); }

function fit(src: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const s = Math.min(1, maxTex / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export async function loadArt(file: File): Promise<LoadedArt> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const buf = await file.arrayBuffer();
  if (ext === 'psd' || ext === 'psb') return loadPsd(file.name, buf);
  if (ext === 'pdf') return loadPdf(file.name, buf);
  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return loadImage(file);
  if (ext === 'ai') {
    // .ai salvo com "Criar arquivo compatível com PDF" abre como PDF (sem as guias).
    try { return await loadPdf(file.name, buf); }
    catch { throw new Error('Não consegui abrir o .ai. Salve com "Criar arquivo compatível com PDF" ou exporte em PDF.'); }
  }
  throw new Error(`Formato .${ext} não suportado. Use PSD, PSB, PDF, PNG ou JPG.`);
}

function loadPsd(name: string, buf: ArrayBuffer): LoadedArt {
  const psd = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true });
  if (!psd.canvas) throw new Error('O PSD não tem imagem composta. No Photoshop, ative "Maximizar compatibilidade" ao salvar.');
  const res = psd.imageResources?.resolutionInfo;
  const dpi = res?.horizontalResolution || 300;
  const mm = (px: number) => px / dpi * 25.4;
  const guides = psd.imageResources?.gridAndGuidesInformation?.guides ?? [];
  return {
    name, kind: 'psd',
    canvas: fit(psd.canvas, psd.width, psd.height),
    widthMM: mm(psd.width), heightMM: mm(psd.height),
    guidesV: guides.filter(g => g.direction === 'vertical').map(g => mm(g.location)),
    guidesH: guides.filter(g => g.direction === 'horizontal').map(g => mm(g.location)),
    cmyk: psd.colorMode === 4,
  };
}

async function loadPdf(name: string, buf: ArrayBuffer): Promise<LoadedArt> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 }); // pontos (1/72 pol)
  const scale = maxTex / Math.max(base.width, base.height);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width);
  c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: c, canvasContext: ctx, viewport: vp } as any).promise;
  await doc.loadingTask.destroy();
  return {
    name, kind: 'pdf', canvas: c,
    widthMM: base.width / 72 * 25.4, heightMM: base.height / 72 * 25.4,
    guidesV: [], guidesH: [], cmyk: false,
  };
}

async function loadImage(file: File): Promise<LoadedArt> {
  const bmp = await createImageBitmap(file);
  const c = fit(bmp, bmp.width, bmp.height);
  bmp.close();
  return { name: file.name, kind: 'image', canvas: c, widthMM: null, heightMM: null, guidesV: [], guidesH: [], cmyk: false };
}
