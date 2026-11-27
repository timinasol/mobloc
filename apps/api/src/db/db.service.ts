import { Injectable, OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';
import { config } from '../config.js';

export type Queryable = Pick<pg.PoolClient, 'query'>;

@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool = new pg.Pool({ connectionString: config().DATABASE_URL, max: 20 });

  async many<T = any>(sql: string, params: unknown[] = [], q: Queryable = this.pool): Promise<T[]> {
    return (await q.query(sql, params)).rows as T[];
  }

  async one<T = any>(sql: string, params: unknown[] = [], q: Queryable = this.pool): Promise<T | undefined> {
    return (await q.query(sql, params)).rows[0] as T | undefined;
  }

  async tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
