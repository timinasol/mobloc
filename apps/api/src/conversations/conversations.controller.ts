import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import multer from 'multer';
import { DOCUMENT_MAX } from '../media/rules.js';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { ConversationsService } from './conversations.service.js';

const ListQuery = z.object({
  scope: z.enum(['mine', 'queue', 'all']).default('all'),
  status: z.enum(['bot', 'queued', 'open', 'pending', 'resolved']).optional(),
  departmentId: z.string().uuid().optional(),
  tagId: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(100).optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const SendBody = z.object({
  body: z.string().trim().min(1).max(4096),
  isPrivate: z.boolean().default(false),
  replyToId: z.string().uuid().optional(),
});
const AttachmentBody = z.object({
  caption: z.string().trim().max(1024).optional().transform((v) => v || null),
  replyToId: z.string().uuid().optional(),
});
const TemplateBody = z.object({
  templateId: z.string().uuid(),
  header: z.array(z.string().max(1024)).max(1).default([]),
  body: z.array(z.string().max(1024)).max(50).default([]),
});
const StartBody = TemplateBody.extend({
  whatsappNumberId: z.string().uuid(),
  phone: z.string().min(8).max(30),
  name: z.string().max(120).optional(),
});
const AssignBody = z.object({ assigneeId: z.string().uuid().nullable() });
const TransferBody = z.object({
  departmentId: z.string().uuid(),
  assigneeId: z.string().uuid().nullable().default(null),
  note: z.string().max(2000).optional(),
});
const StatusBody = z.object({ status: z.enum(['resolved', 'pending', 'open']) });
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('conversations')
export class ConversationsController {
  constructor(private svc: ConversationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    return this.svc.list(user, parse(ListQuery, query));
  }

  @Post('start')
  start(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.svc.start(user, parse(StartBody, body));
  }

  @Get('counts')
  counts(@CurrentUser() user: AuthUser) {
    return this.svc.counts(user);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.get(user, id);
  }

  @Get(':id/messages')
  messages(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Query('before') before?: string) {
    return this.svc.messages(user, id, before ? parse(z.string().datetime({ offset: true }), before) : undefined);
  }

  @Get(':id/history')
  history(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.contactHistory(user, id);
  }

  @Post(':id/messages')
  send(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.svc.send(user, id, parse(SendBody, body));
  }

  @Post(':id/template')
  sendTemplate(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.svc.sendTemplate(user, id, parse(TemplateBody, body));
  }

  /** multipart/form-data: file + caption opcional. O tipo no WhatsApp é decidido pelo mime e tamanho. */
  @Post(':id/attachments')
  @UseInterceptors(FileInterceptor('file', {
    storage: multer.diskStorage({ destination: tmpdir() }),
    limits: { fileSize: DOCUMENT_MAX, files: 1 },
  }))
  async attach(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string,
               @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown) {
    if (!file) throw new BadRequestException('Envie o arquivo no campo "file"');
    try {
      const b = parse(AttachmentBody, body);
      // multer entrega o nome em latin1; o navegador manda UTF-8
      const name = Buffer.from(file.originalname, 'latin1').toString('utf8');
      return await this.svc.send(user, id, {
        body: b.caption, isPrivate: false, replyToId: b.replyToId,
        attachment: { path: file.path, mime: file.mimetype || 'application/octet-stream', size: file.size, name },
      });
    } finally {
      await rm(file.path, { force: true });
    }
  }

  @Post(':id/tags')
  @HttpCode(200)
  addTag(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body() body: unknown) {
    const b = parse(z.object({ tagId: z.string().uuid(), target: z.enum(['conversation', 'contact']).default('conversation') }), body);
    return this.svc.tag(user, id, b.target, b.tagId, true);
  }

  @Delete(':id/tags/:tagId')
  removeTag(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Param('tagId', uuid) tagId: string,
            @Query('target') target?: string) {
    return this.svc.tag(user, id, target === 'contact' ? 'contact' : 'conversation', tagId, false);
  }

  @Post(':id/assign')
  @HttpCode(200)
  assign(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.svc.assign(user, id, parse(AssignBody, body).assigneeId);
  }

  @Post(':id/transfer')
  @HttpCode(200)
  transfer(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body() body: unknown) {
    const b = parse(TransferBody, body);
    return this.svc.transfer(user, id, b.departmentId, b.assigneeId, b.note);
  }

  @Post(':id/status')
  @HttpCode(200)
  status(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.svc.setStatus(user, id, parse(StatusBody, body).status);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.markRead(user, id);
  }
}
