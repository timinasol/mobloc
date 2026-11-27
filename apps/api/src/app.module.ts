import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { config } from './config.js';
import { DbModule } from './db/db.module.js';
import { Db } from './db/db.service.js';
import { QueueModule } from './queue/queue.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthController } from './auth/auth.controller.js';
import { Public } from './auth/decorators.js';
import { WebhookController } from './meta/webhook.controller.js';
import { ConversationsController } from './conversations/conversations.controller.js';
import { ConversationsService } from './conversations/conversations.service.js';
import { AdminController } from './admin/admin.controller.js';
import { MediaController } from './media/media.controller.js';
import { LocalStorage } from './media/storage.js';
import { MetaClients } from './meta/meta-clients.js';
import { CannedController } from './library/canned.controller.js';
import { TagsController } from './library/tags.controller.js';
import { ApiKeyGuard } from './public-api/api-key.guard.js';
import { ApiKeysController } from './public-api/api-keys.controller.js';
import { NotificationsController } from './public-api/notifications.controller.js';
import { NotificationsService } from './public-api/notifications.service.js';
import { DemoController } from './demo/demo.controller.js';
import { TemplatesController } from './templates/templates.controller.js';
import { TemplatesService } from './templates/templates.service.js';

@Public()
@Controller('health')
class HealthController {
  constructor(private db: Db) {}
  @Get()
  async health() {
    await this.db.pool.query('SELECT 1');
    return { ok: true };
  }
}

@Module({
  imports: [
    DbModule,
    QueueModule,
    JwtModule.register({
      global: true,
      secret: config().JWT_SECRET,
      signOptions: { expiresIn: config().JWT_EXPIRES_IN as any },
    }),
    RealtimeModule,
  ],
  controllers: [HealthController, AuthController, WebhookController, ConversationsController, AdminController, MediaController, TemplatesController, CannedController, TagsController, NotificationsController, ApiKeysController, DemoController],
  providers: [ConversationsService, LocalStorage, TemplatesService, NotificationsService, ApiKeyGuard,
    { provide: MetaClients, useFactory: (db: Db) => new MetaClients(db), inject: [Db] }, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
