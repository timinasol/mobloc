import { Global, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { EventBus } from './bus.js';
import { RealtimeGateway } from './realtime.gateway.js';

@Injectable()
export class Bus extends EventBus implements OnModuleDestroy {
  async onModuleDestroy() { await this.close(); }
}

@Global()
@Module({ providers: [Bus, RealtimeGateway], exports: [Bus] })
export class RealtimeModule {}
