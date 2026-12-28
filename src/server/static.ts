import { readdir, readFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { SHAPES, type Shape } from '../shared/types.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

/** Serves the built screen and the optional placeholder images. */
export class StaticFiles {
  constructor(private built: string, private placeholderFolder: string) {}

  /** Shapes that have an image. The app draws the rest itself. */
  async placeholders(): Promise<Shape[]> {
    const files = await readdir(this.placeholderFolder).catch((): string[] => []);
    return SHAPES.filter((shape) => files.includes(`${shape}.webp`));
  }

  async serve(path: string): Promise<Response> {
    const image = /^\/characters\/([a-z-]+\.webp)$/.exec(path)?.[1];
    if (image) return (await this.file(this.placeholderFolder, image)) ?? notFound();
    if (path.startsWith('/assets/')) {
      return (await this.file(this.built, path, 'public, max-age=31536000, immutable')) ?? notFound();
    }
    // Screen addresses can hold dots too, such as the reader's /bots/…/papers/2405.20233v2.
    if (extname(path) && !path.startsWith('/bots/')) return (await this.file(this.built, path)) ?? notFound();
    return (
      (await this.file(this.built, 'index.html')) ??
      new Response('The screen has not been built. Run `npm start`.', { status: 503 })
    );
  }

  private async file(folder: string, path: string, cache = 'no-cache'): Promise<Response | null> {
    let file: string;
    try {
      file = join(folder, decodeURIComponent(path));
      if (!file.startsWith(folder + sep)) return null;
      const bytes = await readFile(file);
      return new Response(new Uint8Array(bytes), {
        headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': cache },
      });
    } catch {
      return null;
    }
  }
}

function notFound(): Response {
  return new Response('Not found', { status: 404 });
}
