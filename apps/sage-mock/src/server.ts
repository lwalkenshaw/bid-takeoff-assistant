import { createMockApp } from './app';

const env = process.env;
const n = (name: string, fallback: number) => (env[name] ? Number(env[name]) : fallback);

const { app } = createMockApp({
  apiKey: env.SAGE_API_KEY ?? 'dev-sage-key',
  webhookUrl: env.WEBHOOK_URL ?? 'http://localhost:4000/webhooks/sage',
  webhookSecret: env.SAGE_WEBHOOK_SECRET ?? 'dev-webhook-secret',
  failureRate: n('FAILURE_RATE', 0.3),
  lostResponseRate: n('LOST_RESPONSE_RATE', 0.2),
  duplicateWebhookRate: n('DUPLICATE_WEBHOOK_RATE', 0.5),
  webhookDelayMs: n('WEBHOOK_DELAY_MS', 2000),
  rateLimit: { capacity: n('RATE_LIMIT_BURST', 2), refillPerSec: n('RATE_LIMIT_PER_SEC', 0.5) },
});

const port = n('PORT', 4100);
app.listen(port, () => {
  console.log(`[sage-mock] listening on http://localhost:${port}`);
});
