import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';

export class FileTooLargeError extends Error {}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'audio/aac': 'aac', 'audio/amr': 'amr', 'application/pdf': 'pdf',
};

export function extFor(mime: string): string {
  return EXT[mime.split(';')[0]!.trim()] ?? 'bin';
}

/**
 * Armazenamento em disco local (volume do Docker na VPS). As chaves são sempre geradas
 * aqui, nunca vêm do usuário. Para trocar por S3/MinIO no futuro basta outra
 * implementação com put/open/remove.
 */
export class LocalStorage {
  private readonly root = resolve(config().STORAGE_DIR);

  newKey(prefix: 'inbound' | 'outbound', mime: string): string {
    const d = new Date();
    return `${prefix}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${extFor(mime)}`;
  }

  private path(key: string): string {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + '/')) throw new Error('chave de mídia inválida');
    return p;
  }

  /** Grava o fluxo; devolve tamanho e sha256. Grava em arquivo temporário e renomeia no fim. */
  async put(key: string, source: Readable | Buffer, maxBytes: number): Promise<{ size: number; sha256: string }> {
    const final = this.path(key);
    await mkdir(dirname(final), { recursive: true });
    const tmp = `${final}.part`;
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new FileTooLargeError(`arquivo maior que ${Math.round(maxBytes / 1048576)} MB`));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(Buffer.isBuffer(source) ? Readable.from([source]) : source, meter, createWriteStream(tmp));
      await rename(tmp, final);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    return { size, sha256: hash.digest('hex') };
  }

  open(key: string) {
    return createReadStream(this.path(key));
  }

  async size(key: string): Promise<number> {
    return (await stat(this.path(key))).size;
  }

  absolutePath(key: string): string {
    return this.path(key);
  }
}

export const storage = () => new LocalStorage();
