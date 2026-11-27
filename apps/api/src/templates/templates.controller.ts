import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { TemplateDraft } from './template-rules.js';
import { TemplatesService } from './templates.service.js';

@Controller('templates')
export class TemplatesController {
  constructor(private svc: TemplatesService) {}

  /** ?approved=1 → só os que podem ser enviados (usado pelos atendentes). */
  @Get()
  list(@Query('approved') approved?: string) {
    return this.svc.list(approved === '1' || approved === 'true');
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @Roles('admin', 'supervisor')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.svc.create(user, parse(TemplateDraft, body));
  }

  @Roles('admin', 'supervisor')
  @Post('sync')
  @HttpCode(200)
  sync() {
    return this.svc.sync();
  }

  @Roles('admin', 'supervisor')
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.remove(id);
  }
}
