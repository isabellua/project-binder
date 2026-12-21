# project-binder

Visualizador 3D de binders personalizados. Envie a arte com as guias e veja como fica no binder físico (capa, impressão interna e luva). Tudo roda no navegador; o arquivo não é enviado para nenhum servidor.

## Rodar

```bash
npm install
npm run dev      # desenvolvimento
npm run build    # gera dist/ (site estático)
```

## Formatos aceitos

| Formato | Como o modelo é identificado |
|---|---|
| PSD / PSB | Lê as guias do arquivo (vincos de 3 mm separam as placas) e confere com o catálogo. |
| PDF (ex.: PDF/X-1a) | Pelo tamanho da página em mm, comparado ao catálogo. |
| PNG / JPG | Pela proporção da imagem; confira o modelo selecionado. |
| AI | Só se salvo com "Criar arquivo compatível com PDF" (abre como PDF, sem guias). |

## Como as guias são interpretadas

- Intervalos de até 4,5 mm entre guias = vinco entre placas. Guias no meio de uma placa são ignoradas.
- 3 placas: contracapa · lombada · capa (fechamento simples).
- 5 placas com pontas iguais: orelha interna · contracapa · lombada · capa · orelha externa (magnético).
- 5 placas com pontas diferentes: orelha frontal · orelha lateral · contracapa · lombada · capa (magnético com aba frontal).
- Impressão interna: mesma lógica, mas espelhada (o arquivo é visto por dentro).
- Luva: 4 guias verticais (face frontal · fundo · face traseira) e 2 horizontais.
- Espessura do papelão: 2 mm (`BOARD` em `src/binder3d.ts`).

## Catálogo de modelos

`src/catalog.json` é gerado a partir dos PSD-modelo (não versionados):

```bash
npm run catalog -- "/caminho/para/CAPAS BINDERS"
```

## Argolas

Tipo e quantidade seguem a tabela da loja (`ringSpec` em `src/layout.ts`): O no A8 e A5 (presas na lombada), D nos demais (presas na contracapa). As posições ao longo da altura são aproximadas.
