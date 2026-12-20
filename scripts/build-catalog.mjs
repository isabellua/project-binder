// Gera src/catalog.json lendo as guias dos PSD/PSB-modelo.
// Uso: node scripts/build-catalog.mjs "<pasta CAPAS BINDERS>"
import fs from 'fs';
import path from 'path';
import { readPsd } from 'ag-psd';

const root = process.argv[2];
if (!root) { console.error('informe a pasta dos modelos'); process.exit(1); }

const walk = d => fs.readdirSync(d, { withFileTypes: true })
  .flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

const fix = s => s.replace(/#U([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
const r1 = n => Math.round(n * 10) / 10;

const out = [];
for (const file of walk(root).filter(f => /\.ps[db]$/i.test(f)).sort()) {
  const rel = fix(path.relative(root, file));
  const psd = readPsd(fs.readFileSync(file), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  const dpi = psd.imageResources?.resolutionInfo?.horizontalResolution ?? 300;
  const mm = px => r1(px / dpi * 25.4);
  const guides = psd.imageResources?.gridAndGuidesInformation?.guides ?? [];
  const v = guides.filter(g => g.direction === 'vertical').map(g => mm(g.location)).sort((a, b) => a - b);
  const h = guides.filter(g => g.direction === 'horizontal').map(g => mm(g.location)).sort((a, b) => a - b);

  const up = rel.toUpperCase();
  const part = up.startsWith('LUVAS') ? 'luva' : /INTERNA/.test(up) ? 'interna' : 'capa';
  let size = 'A5';
  if (/A4 WIDE/.test(up)) size = 'A4 WIDE';
  else if (/A4/.test(up)) size = 'A4';
  else if (/A8/.test(up)) size = 'A8';
  else if (/EXTRA WIDE/.test(up)) size = 'A5 EXTRA WIDE';
  else if (/A5 ?W(IDE)?/.test(up)) size = 'A5 WIDE';
  const g = up.match(/(?:G|GARRA |W| )(\d{2}) ?MM|A5W(\d{2})|WIDE (\d{2})\b/);
  let garra = g ? Number(g[1] ?? g[2] ?? g[3]) : null;
  if (!garra) garra = size === 'A8' ? 20 : size === 'A5' ? 30 : null;
  const closure = /SIMPLES|SEM ABAS/.test(up) ? 'simples' : /ABA FRONTAL/.test(up) ? 'aba-frontal' : part === 'luva' ? null : 'magnetico';

  out.push({
    id: path.basename(rel).replace(/\.ps[db]$/i, '').trim(),
    file: rel, part, size, garra, closure,
    variant: /7 BOLSOS/.test(up) ? '7 bolsos' : null,
    widthMM: mm(psd.width), heightMM: mm(psd.height),
    guidesV: v, guidesH: h,
  });
}
fs.writeFileSync(new URL('../src/catalog.json', import.meta.url), JSON.stringify(out, null, 1));
console.log(out.map(o => `${o.part}\t${o.size}\t${o.garra}\t${o.closure}\t${o.variant ?? ''}\t${o.widthMM}x${o.heightMM}\t${o.file}`).join('\n'));
