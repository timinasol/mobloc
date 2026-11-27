import { Global, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { createQueues } from './queues.js';

@Injectable()
export class Queues implements OnModuleDestroy {
  private readonly q = createQueues();
  get inbound() { return this.q.inbound; }
  get outbound() { return this.q.outbound; }
  get media() { return this.q.media; }
  get assign() { return this.q.assign; }
  async onModuleDestroy() {
    await Promise.all([this.q.inbound.close(), this.q.outbound.close(), this.q.media.close(), this.q.assign.close()]);
  }
}

@Global()
@Module({ providers: [Queues], exports: [Queues] })
export class QueueModule {}
