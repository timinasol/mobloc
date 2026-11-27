import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { config } from './config.js';
import { migrate } from './db/migrate.js';

export async function createApp() {
  const c = config();
  const { AppModule } = await import('./app.module.js');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // necessário para validar a assinatura da Meta
    logger: c.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'],
  });
  app.set('trust proxy', 1);
  app.useBodyParser('json', { limit: '5mb' });
  // tudo sob /api, exceto o webhook da Meta e o health check
  app.setGlobalPrefix('api', {
    exclude: [{ path: 'webhooks/meta', method: RequestMethod.ALL }, { path: 'health', method: RequestMethod.GET }],
  });
  app.enableCors({ origin: c.CORS_ORIGIN.split(','), credentials: true });
  app.enableShutdownHooks();
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await migrate(config().DATABASE_URL);
  const app = await createApp();
  await app.listen(config().PORT, '0.0.0.0');
  console.log(`API ouvindo na porta ${config().PORT}`);
}
