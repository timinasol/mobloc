import { BadGatewayException, BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Post } from '@nestjs/common';
import { z } from 'zod';
import { config } from '../config.js';
import { Public, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { Db } from '../db/db.service.js';
import { LocalStorage } from '../media/storage.js';
import { normalizePhone } from '../contacts/phone.js';
import { DEMO_CUSTOMERS, DEMO_USERS, resetDemo } from './seed.js';

const CustomerMessage = z.object({
  phone: z.string().min(8).max(30),
  name: z.string().trim().max(80).optional(),
  text: z.string().trim().max(1000).optional(),
  attachment: z.enum(['none', 'image', 'document']).default('none'),
});

function demoOnly() {
  if (!config().DEMO_MODE) throw new NotFoundException();
}

@Controller()
export class DemoController {
  constructor(private db: Db, private store: LocalStorage) {}

  /** Público: a tela de login mostra os acessos de demonstração. */
  @Public()
  @Get('config')
  cfg() {
    const c = config();
    if (!c.DEMO_MODE) return { demo: false };
    return {
      demo: true,
      password: c.DEMO_PASSWORD,
      accounts: DEMO_USERS.map((u) => ({ name: u.name, email: u.email, role: u.role, label: u.label })),
      customers: DEMO_CUSTOMERS,
    };
  }

  /** Simula um cliente mandando mensagem no WhatsApp (passa pelo mesmo caminho do webhook real). */
  @Roles('admin', 'supervisor')
  @Post('demo/customer-message')
  @HttpCode(200)
  async customerMessage(@Body() body: unknown) {
    demoOnly();
    const b = parse(CustomerMessage, body);
    const from = normalizePhone(b.phone);
    if (!from) throw new BadRequestException('Telefone inválido');
    if (b.attachment === 'none' && !b.text) throw new BadRequestException('Escreva a mensagem');
    const res = await fetch(`${config().DEMO_SIMULATOR_URL}/simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, name: b.name || 'Cliente', text: b.text, image: b.attachment === 'image', document: b.attachment === 'document' }),
    }).catch(() => null);
    if (!res?.ok) throw new BadGatewayException('Simulador da Meta indisponível');
    return { ok: true };
  }

  @Roles('admin')
  @Post('demo/reset')
  @HttpCode(200)
  async reset() {
    demoOnly();
    await this.db.tx((tx) => resetDemo(tx, this.store));
    return { ok: true };
  }
}
