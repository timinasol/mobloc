import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Public } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { ApiKeyGuard, type ApiKeyContext } from './api-key.guard.js';
import { NotificationsService } from './notifications.service.js';

const Variable = z.union([z.string(), z.number()]).transform(String);
const SendBody = z.object({
  phone: z.string().min(8).max(30),
  name: z.string().max(120).optional(),
  template: z.string().min(1).max(512),
  language: z.string().max(10).optional(),
  // aceita lista ["Maria","#123"] ou objeto {"1":"Maria","2":"#123"}
  variables: z.union([z.array(Variable), z.record(z.string().regex(/^\d+$/), Variable)]).default([]),
  headerVariables: z.array(Variable).max(1).default([]),
  whatsappNumberId: z.string().uuid().optional(),
  department: z.string().max(100).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

function toList(v: string[] | Record<string, string>): string[] {
  if (Array.isArray(v)) return v;
  const keys = Object.keys(v).map(Number).sort((a, b) => a - b);
  return keys.map((k) => v[String(k)]!);
}

/**
 * API pública para sistemas externos (ERP, loja, cobrança) enviarem avisos por template.
 * Autenticação: Authorization: Bearer atd_...  (criada em Administração → API)
 */
@Public()
@UseGuards(ApiKeyGuard)
@Controller('v1/notifications')
export class NotificationsController {
  constructor(private svc: NotificationsService) {}

  @Post()
  async send(@Req() req: { apiKey: ApiKeyContext }, @Body() body: unknown,
             @Headers('idempotency-key') idemHeader: string | undefined, @Res({ passthrough: true }) res: Response) {
    const b = parse(SendBody, body);
    const { created, notification } = await this.svc.send(req.apiKey, {
      phone: b.phone, name: b.name, template: b.template, language: b.language,
      header: b.headerVariables, body: toList(b.variables),
      whatsappNumberId: b.whatsappNumberId, department: b.department,
      idempotencyKey: b.idempotencyKey ?? idemHeader, metadata: b.metadata,
    });
    res.status(created ? 202 : 200);
    return notification;
  }

  @Get(':id')
  get(@Req() req: { apiKey: ApiKeyContext }, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(req.apiKey, id);
  }
}
