import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DocumentType } from '@learning-labs/contracts';
import { ApiError } from './errors';

const EXT: Record<string, DocumentType> = { '.pdf': 'pdf', '.md': 'markdown', '.markdown': 'markdown', '.txt': 'texte', '.text': 'texte' };

export function detectType(originalName: string): DocumentType | null {
  const m = /\.[^.]+$/.exec(originalName.toLowerCase());
  return m ? (EXT[m[0]] ?? null) : null;
}

/** Nettoie le nom affiché (jamais utilisé comme chemin). */
export function sanitizeDisplayName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) || 'document';
}

export class DocumentStorage {
  readonly root: string;
  constructor(dataDir: string) { this.root = resolve(dataDir); }
  private get tmpDir() { return join(this.root, 'tmp'); }
  private get docsDir() { return join(this.root, 'documents'); }

  /** Les chemins stockés en base sont relatifs à la racine de données ; on vérifie qu'ils n'en sortent pas. */
  resolveStored(rel: string): string {
    const abs = resolve(this.root, rel);
    if (!abs.startsWith(this.root + sep)) throw new Error('Chemin de stockage invalide');
    return abs;
  }

  async receive(stream: NodeJS.ReadableStream & { truncated?: boolean }, type: DocumentType, projectId: string) {
    await mkdir(this.tmpDir, { recursive: true, mode: 0o700 });
    const tmp = join(this.tmpDir, `${randomUUID()}.part`);
    const hash = createHash('sha256');
    let size = 0;
    const counter = new Transform({
      transform(chunk, _enc, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); },
    });
    try {
      await pipeline(stream, counter, createWriteStream(tmp, { mode: 0o600 }));
      if ((stream as any).truncated) throw new ApiError(413, 'FILE_TOO_LARGE', 'Fichier trop volumineux');
      if (size === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'Fichier vide');
      await this.verifyContent(tmp, type);
    } catch (err) {
      await rm(tmp, { force: true });
      if (err instanceof ApiError) throw err;
      // pipeline interrompu par la limite de taille du parseur multipart
      if ((err as any)?.code === 'FST_REQ_FILE_TOO_LARGE') throw new ApiError(413, 'FILE_TOO_LARGE', 'Fichier trop volumineux');
      throw err;
    }
    const id = randomUUID();
    const rel = join('documents', projectId, `${id}.bin`);
    const dest = this.resolveStored(rel);
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
    await rename(tmp, dest);
    return { id, storagePath: rel, sizeBytes: size, sha256: hash.digest('hex') };
  }

  private async verifyContent(path: string, type: DocumentType) {
    const fh = await open(path, 'r');
    try {
      const buf = Buffer.alloc(65536);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      const head = buf.subarray(0, bytesRead);
      if (type === 'pdf') {
        if (!head.subarray(0, 1024).includes('%PDF-')) throw new ApiError(415, 'UNSUPPORTED_FILE_TYPE', "Ce fichier n'est pas un PDF valide");
        return;
      }
      if (head.includes(0)) throw new ApiError(415, 'UNSUPPORTED_FILE_TYPE', 'Fichier binaire refusé : texte ou Markdown attendu');
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: bytesRead === buf.length });
      } catch {
        throw new ApiError(415, 'UNSUPPORTED_FILE_TYPE', 'Le texte doit être encodé en UTF-8');
      }
    } finally {
      await fh.close();
    }
  }

  /** Lit un document texte/Markdown (UTF-8) et en retourne une tranche de caractères. */
  async readTextSlice(rel: string, offset: number, maxChars: number) {
    const { readFile } = await import('node:fs/promises');
    const text = (await readFile(this.resolveStored(rel), 'utf8')).replace(/^\uFEFF/, '');
    const slice = text.slice(offset, offset + maxChars);
    return { text: slice, offset, nextOffset: offset + slice.length < text.length ? offset + slice.length : null, totalChars: text.length };
  }

  async remove(rel: string) { await rm(this.resolveStored(rel), { force: true }); }
}
