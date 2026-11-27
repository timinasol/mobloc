import { Controller, ForbiddenException, Get, HttpCode, Logger, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { config } from '../config.js';
import { Db } from '../db/db.service.js';
import { Queues } from '../queue/queue.module.js';
import { Public } from '../auth/decorators.js';
import { isValidSignature } from './signature.js';
import { webhookJobId } from '../queue/queues.js';

@Public()
@Controller('webhooks/meta')
export class WebhookController {
  private readonly log = new Logger('MetaWebhook');
  constructor(private db: Db, private queues: Queues) {}

  /** Verificação feita pela Meta ao cadastrar a URL do webhook. */
  @Get()
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string,
         @Query('hub.challenge') challenge: string, @Res() res: Response) {
    if (mode === 'subscribe' && token === config().META_VERIFY_TOKEN) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    throw new ForbiddenException();
  }

  /**
   * Recebe eventos. Grava o payload bruto e enfileira — responde 200 rápido
   * (a Meta reenvia se demorarmos) e o worker processa com retentativas.
   */
  @Post()
  @HttpCode(200)
  async receive(@Req() req: Request & { rawBody?: Buffer }) {
    const raw = req.rawBody;
    if (!raw || !isValidSignature(raw, req.header('x-hub-signature-256'), config().META_APP_SECRET)) {
      this.log.warn('webhook com assinatura inválida descartado');
      throw new ForbiddenException('assinatura inválida');
    }
    const row = await this.db.one<{ id: string; received_at: Date }>(
      'INSERT INTO webhook_inbox(source, payload) VALUES ($1, $2) RETURNING id, received_at', ['meta', req.body]);
    await this.queues.inbound.add('webhook', { webhookId: String(row!.id) }, { jobId: webhookJobId(row!) });
    return { ok: true };
  }
}
