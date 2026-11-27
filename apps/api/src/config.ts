import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa de pelo menos 32 caracteres'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  // chave AES-256 em base64 (32 bytes) para cifrar tokens da Meta e credenciais de integrações
  APP_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'APP_ENCRYPTION_KEY deve ter 32 bytes em base64 (openssl rand -base64 32)',
  }),
  META_APP_SECRET: z.string().min(1),
  META_VERIFY_TOKEN: z.string().min(1),
  META_GRAPH_URL: z.string().url().default('https://graph.facebook.com'),
  META_GRAPH_VERSION: z.string().default('v23.0'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  // pasta onde ficam os arquivos de mídia (volume persistente em produção)
  STORAGE_DIR: z.string().default('./data/media'),
  // Modo demonstração: dados de exemplo, simulador de cliente e nenhuma mensagem real
  DEMO_MODE: z.enum(['0', '1']).default('0').transform((v) => v === '1'),
  DEMO_PASSWORD: z.string().min(6).default('demo1234'),
  DEMO_SIMULATOR_URL: z.string().url().default('http://meta-simulador:4010'),
}).superRefine((c, ctx) => {
  // trava: demonstração nunca pode falar com a Meta de verdade
  if (c.DEMO_MODE && /graph\.facebook\.com/.test(c.META_GRAPH_URL)) {
    ctx.addIssue({ code: 'custom', path: ['META_GRAPH_URL'], message: 'em DEMO_MODE, aponte META_GRAPH_URL para o simulador' });
  }
});

export type AppConfig = z.infer<typeof schema>;

let cached: AppConfig | undefined;

export function config(): AppConfig {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
      throw new Error(`Configuração inválida:\n${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Apenas para testes. */
export function resetConfig() {
  cached = undefined;
}
