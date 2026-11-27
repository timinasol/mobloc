import { Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators.js';
import { Db } from '../db/db.service.js';
import { verifyMediaSignature } from './media-url.js';
import { LocalStorage } from './storage.js';

// Só estes tipos abrem no navegador; o resto é baixado (evita HTML/SVG malicioso rodando no nosso domínio)
const INLINE = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp)|audio\/.+|application\/pdf)$/;

@Public()
@Controller('media')
export class MediaController {
  constructor(private db: Db, private store: LocalStorage) {}

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string, @Query('exp') exp: string, @Query('sig') sig: string,
            @Query('download') download: string | undefined, @Res() res: Response) {
    if (!verifyMediaSignature(id, exp, sig)) throw new ForbiddenException('Link de mídia inválido ou expirado');
    const f = await this.db.one<{ storage_key: string; mime_type: string; original_name: string | null }>(
      'SELECT storage_key, mime_type, original_name FROM media_files WHERE id = $1', [id]);
    if (!f) throw new NotFoundException();
    const inline = INLINE.test(f.mime_type) && download === undefined;
    const name = f.original_name ?? `arquivo.${f.storage_key.split('.').pop()}`;
    res.sendFile(this.store.absolutePath(f.storage_key), {
      headers: {
        'Content-Type': f.mime_type,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        // PDF precisa do visualizador do navegador; o resto roda isolado
        ...(f.mime_type === 'application/pdf' ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'" }),
      },
    }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  }
}
