// Downloads temporary character images. Their licence is noncommercial: replace them before sharing Outpost.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Shape } from '../src/shared/types.ts';

const REPO = 'openbot-hub/openbot';
const FOLDER = 'packages/ui/src/assets/plush/server/shape';
const FILES: Record<Shape, string> = {
  circle: 'cercle', square: 'carre', 'soft-square': 'squircle', capsule: 'capsule', pebble: 'galet',
  hexagon: 'hexagone', pentagon: 'pentagone', diamond: 'losange', cloud: 'nuage', triangle: 'triangle',
};

const target = resolve(import.meta.dirname, '../assets/placeholder');
await mkdir(target, { recursive: true });
await Promise.all(Object.entries(FILES).map(async ([shape, file]) => {
  const response = await fetch(`https://raw.githubusercontent.com/${REPO}/main/${FOLDER}/${file}.webp`);
  if (!response.ok) throw new Error(`Could not download ${file}.webp (${response.status}).`);
  await writeFile(join(target, `${shape}.webp`), new Uint8Array(await response.arrayBuffer()));
}));
await writeFile(join(target, 'SOURCE.md'), `# Placeholder images

Temporary. Replace these before Outpost is shared or sold.

- Source: https://github.com/${REPO}/tree/main/${FOLDER}
- Licence: PolyForm Noncommercial 1.0.0, https://polyformproject.org/licenses/noncommercial/1.0.0
- Changes: files renamed. The app tints them and draws its own eyes.
`);
console.log(`Saved ${Object.keys(FILES).length} images to ${target}`);
