import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { paperId } from '../shared/types.ts';
import type { PaperVersion } from './db.ts';

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/** The only code that touches the PDFs and figures kept in `<data folder>/papers/<paper>/`. */
export class PaperFiles {
  constructor(private folder: string) {}

  readPdf(paper: PaperVersion): Promise<Uint8Array | null> {
    return read(join(this.of(paper), 'original.pdf'));
  }

  hasPdf(paper: PaperVersion): Promise<boolean> {
    return exists(join(this.of(paper), 'original.pdf'));
  }

  async savePdf(paper: PaperVersion, bytes: Uint8Array): Promise<void> {
    await this.save(join(this.of(paper), 'original.pdf'), bytes);
  }

  /** `name` is the figure's name on arXiv, which only gives its kind of image. */
  async readFigure(paper: PaperVersion, index: number, name: string): Promise<{ bytes: Uint8Array; type: string } | null> {
    const bytes = await read(this.figure(paper, index, name));
    return bytes && { bytes, type: TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream' };
  }

  hasFigure(paper: PaperVersion, index: number, name: string): Promise<boolean> {
    return exists(this.figure(paper, index, name));
  }

  async saveFigure(paper: PaperVersion, index: number, name: string, bytes: Uint8Array): Promise<void> {
    await this.save(this.figure(paper, index, name), bytes);
  }

  async remove(papers: PaperVersion[]): Promise<void> {
    for (const paper of papers) await rm(this.of(paper), { recursive: true, force: true });
  }

  /** arXiv numbers use no underscores, so swapping the slash in older ones can't make two papers share a folder. */
  private of(paper: PaperVersion): string {
    return join(this.folder, paperId(paper).replace('/', '_'));
  }

  private figure(paper: PaperVersion, index: number, name: string): string {
    return join(this.of(paper), 'figures', `${index}${extname(name).toLowerCase()}`);
  }

  private async save(file: string, bytes: Uint8Array): Promise<void> {
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    await writeFile(file, bytes, { mode: 0o600 });
  }
}

async function read(file: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}

function exists(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false);
}
