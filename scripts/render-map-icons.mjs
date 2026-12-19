// Renders the map-symbol icons for optional map layers from the SVG sources below into PNGs at
// 1×/2×/3×. Deterministic: resvg, no system fonts, fixed sizes. Original artwork in the brand's
// black/white only; letters are drawn as paths.
// Usage: node scripts/render-map-icons.mjs [--check] [--sheet <file.png>]
//   --check fails if committed PNGs differ; --sheet writes only a 3× contact sheet for review.
import { Resvg } from '@resvg/resvg-js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = `${root}assets/map/`;

// Brand inks (src/theme/palette.ts), the same values as scripts/render-navigation-assets.mjs.
const inks = {
  light: { ink: '#09090B', edge: '#FFFFFF' },
  dark: { ink: '#FFFFFF', edge: '#000000' },
};

/** 32 dp canvas; the image centre is the map position. Every badge is 24 dp across its outline. */
const SIZE = 32;
const disc = (fill, stroke, width) => `<circle cx="16" cy="16" r="${12 - width / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"/>`;
const line = (d, color, width = 2) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const solid = (d, color, width = 1.6) => `<path d="${d}" fill="${color}" stroke="${color}" stroke-width="${width}" stroke-linejoin="round"/>`;

// Public things on the map: an edge-coloured disc with an ink outline and an ink glyph.
const plain = glyph => ({ ink, edge }) => disc(edge, ink, 1.6) + glyph(ink, edge);
// The user's own places: inverted, so they read as distinct at a glance; the edge outline
// separates the ink disc from the basemap.
const own = glyph => ({ ink, edge }) => disc(ink, edge, 1.6) + glyph(edge, ink);

const icons = {
  // A bookmark ribbon with a notched bottom.
  saved: own(g => solid('M12.2 9.8 H19.8 V22 L16 18.9 L12.2 22 Z', g)),
  // A house: roof chevron over a body with a door.
  home: own(g => line('M9.4 15.8 L16 9.6 L22.6 15.8', g, 2.1)
    + line('M11.6 15 V21.8 H20.4 V15', g, 2.1)
    + line('M16 21.8 V18.4', g, 2.1)),
  // A briefcase: a solid body cut by a belt line, under a handle.
  work: own((g, back) => line('M13.3 12.6 V11.4 Q13.3 10.2 14.5 10.2 H17.5 Q18.7 10.2 18.7 11.4 V12.6', g)
    + solid('M10.4 13.6 H21.6 V21.2 H10.4 Z', g, 2)
    + line('M9.4 16.9 H22.6', back, 1.3)),
  // A water drop.
  water: plain(g => solid('M16 9.2 C13.4 12.4 11.3 15.2 11.3 17.8 A4.7 4.7 0 0 0 20.7 17.8 C20.7 15.2 18.6 12.4 16 9.2 Z', g, 1.4)),
  // The letters "WC" as stroked paths.
  toilets: plain(g => line('M8.5 12.6 L10.1 19.4 L11.7 14.4 L13.3 19.4 L14.9 12.6', g, 1.8)
    + line('M22.9 13.9 A3.5 3.5 0 1 0 22.9 18.1', g, 1.8)),
  // A side-view CCTV camera: a box body hinged on an arm from a wall plate and angled down; the
  // lens end is the lower right.
  camera: plain(g => `<g transform="translate(0.2 1)">`
    + line('M9.3 10.6 V18.2', g, 2.1)
    + line('M9.3 14.2 H12.4', g, 2.1)
    + `<g transform="rotate(18 12 13.6)">`
    + solid('M12.6 11.2 H20.4 V16.4 H12.6 Z', g, 1.8)
    + line('M23.4 11.3 V16.3', g, 1.6)
    + `</g></g>`),
  // A plate reader: a number plate with three marks under a lens dot.
  plate: plain(g => `<circle cx="16" cy="10.6" r="1.75" fill="${g}"/>`
    + line('M10.4 14.6 H21.6 V21 H10.4 Z', g, 1.8)
    + line('M13 17.8 H13.1 M16 17.8 H16.1 M19 17.8 H19.1', g, 1.9)),
  // A speed-limit road sign: a thick ring with an empty 17.6 dp centre; the app draws the limit
  // as map text on top.
  speed: ({ ink, edge }) => disc(edge, ink, 3.2),
  // The letter "P" as a stroked path: a monitored car park. The free spaces are drawn as map text below it.
  parking: plain(g => line('M13.4 21.6 V10.6 H16.6 A3.3 3.3 0 0 1 16.6 17.2 H13.4', g, 2.3)),
  // A shield: police and other law-enforcement offices.
  police: plain(g => solid('M16 9.6 L21 11.4 V15.6 C21 18.8 19 21.1 16 22.4 C13 21.1 11 18.8 11 15.6 V11.4 Z', g, 1.4)),
  // A five-pointed star: military areas and buildings.
  military: plain(g => solid('M16.0 10.0 L17.6 14.2 L22.1 14.4 L18.6 17.2 L19.8 21.6 L16.0 19.1 L12.2 21.6 L13.4 17.2 L9.9 14.4 L14.4 14.2 Z', g, 1.2)),
  // A barred window: prisons and detention centres.
  prison: plain(g => line('M11 10.6 H21 V21.4 H11 Z', g, 1.8) + line('M14.3 10.6 V21.4 M17.7 10.6 V21.4', g, 1.6)),
  // A vertical traffic-signal housing with three lamps.
  redlight: plain((g, back) => solid('M13.6 9.6 H18.4 V22.4 H13.6 Z', g, 2.6)
    + [11.5, 16, 20.5].map(y => `<circle cx="16" cy="${y}" r="1.45" fill="${back}"/>`).join('')),
};

const outputs = {};
for (const [name, draw] of Object.entries(icons)) {
  for (const [scheme, colors] of Object.entries(inks)) {
    for (const scale of [1, 2, 3]) {
      const size = SIZE * scale;
      outputs[`${name}-${scheme}${scale === 1 ? '' : `@${scale}x`}.png`] =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${SIZE} ${SIZE}">${draw(colors)}</svg>`;
    }
  }
}

const render = svg => new Resvg(svg, { font: { loadSystemFonts: false }, shapeRendering: 2, background: undefined }).render().asPng();

// Review aid, not an app asset: every icon at 3×, light icons on a light ground above dark icons
// on a dark ground, from the same bodies as the PNGs.
const sheetAt = process.argv.indexOf('--sheet');
if (sheetAt !== -1) {
  const target = process.argv[sheetAt + 1];
  if (!target) { console.error('--sheet needs a file path'); process.exit(2); }
  const cell = SIZE * 3 + 24;
  const names = Object.keys(icons);
  const grounds = { light: '#F4F4F5', dark: '#18181B' };
  const rows = Object.entries(inks).map(([scheme, colors], row) =>
    `<rect x="0" y="${row * cell}" width="${names.length * cell}" height="${cell}" fill="${grounds[scheme]}"/>`
    + names.map((name, column) => `<g transform="translate(${column * cell + 12} ${row * cell + 12}) scale(3)">${icons[name](colors)}</g>`).join(''));
  writeFileSync(target, render(`<svg xmlns="http://www.w3.org/2000/svg" width="${names.length * cell}" height="${2 * cell}">${rows.join('')}</svg>`));
  console.log(`wrote the contact sheet to ${target}`);
  process.exit(0);
}

const check = process.argv.includes('--check');
mkdirSync(out, { recursive: true });
let stale = 0;
for (const [file, svg] of Object.entries(outputs)) {
  const png = render(svg);
  const path = `${out}${file}`;
  if (check) {
    let current = null;
    try { current = readFileSync(path); } catch {}
    const same = current && createHash('sha256').update(current).digest('hex') === createHash('sha256').update(png).digest('hex');
    if (!same) { stale += 1; console.error(`stale: assets/map/${file}`); }
  } else {
    writeFileSync(path, png);
  }
}
if (!check) console.log(`wrote ${Object.keys(outputs).length} files to assets/map/`);
if (stale) process.exit(1);
