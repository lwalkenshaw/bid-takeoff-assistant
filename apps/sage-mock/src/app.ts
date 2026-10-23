import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { EstimatePayloadSchema, WEBHOOK_SIGNATURE_HEADER, type WebhookEvent } from '@bta/shared';

/**
 * A deliberately unreliable stand-in for an accounting API (loosely modelled on how ERPs such as
 * Sage Intacct accept documents; it is NOT the real Sage Intacct API). It exists so the client's
 * retry, idempotency and webhook handling can be demonstrated and tested end to end.
 */
export interface MockOptions {
  apiKey: string;
  webhookUrl: string | null;
  webhookSecret: string;
  /** Chance of a 503 before anything is committed. */
  failureRate: number;
  /** Chance the estimate is committed but the response is "lost" (504). Retrying must not duplicate it. */
  lostResponseRate: number;
  /** Chance each webhook is delivered twice. */
  duplicateWebhookRate: number;
  webhookDelayMs: number;
  rateLimit: { capacity: number; refillPerSec: number };
  random?: () => number;
  log?: (msg: string) => void;
}

interface StoredEstimate {
  estimateId: string;
  externalId: string;
  payloadHash: string;
  status: 'accepted' | 'posted';
  createdAt: string;
  lineCount: number;
}

export function signWebhook(secret: string, rawBody: string, timestampSec: number): string {
  const mac = crypto.createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

export function createMockApp(opts: MockOptions) {
  const random = opts.random ?? Math.random;
  const log = opts.log ?? ((m: string) => console.log(`[sage-mock] ${m}`));
  const byKey = new Map<string, StoredEstimate>();
  const estimates: StoredEstimate[] = [];
  const bucket = { tokens: opts.rateLimit.capacity, last: Date.now() };
  const pendingWebhooks: Promise<void>[] = [];

  function takeToken(): number | null {
    const now = Date.now();
    bucket.tokens = Math.min(
      opts.rateLimit.capacity,
      bucket.tokens + ((now - bucket.last) / 1000) * opts.rateLimit.refillPerSec,
    );
    bucket.last = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return null;
    }
    return Math.ceil((1 - bucket.tokens) / opts.rateLimit.refillPerSec);
  }

  async function deliver(event: WebhookEvent) {
    if (!opts.webhookUrl) return;
    const body = JSON.stringify(event);
    const copies = random() < opts.duplicateWebhookRate ? 2 : 1;
    for (let copy = 0; copy < copies; copy++) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(opts.webhookUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [WEBHOOK_SIGNATURE_HEADER]: signWebhook(opts.webhookSecret, body, Math.floor(Date.now() / 1000)),
            },
            body,
          });
          log(`webhook ${event.id} copy ${copy + 1} -> ${res.status}`);
          if (res.ok) break;
        } catch (err) {
          log(`webhook ${event.id} delivery failed: ${(err as Error).message}`);
        }
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }

  function schedulePosting(est: StoredEstimate) {
    const p = new Promise<void>((resolve) => {
      setTimeout(async () => {
        est.status = 'posted';
        await deliver({
          id: `evt_${crypto.randomUUID()}`,
          type: 'estimate.posted',
          createdAt: new Date().toISOString(),
          data: { estimateId: est.estimateId, externalId: est.externalId },
        });
        resolve();
      }, opts.webhookDelayMs);
    });
    pendingWebhooks.push(p);
  }

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/v1/estimates', (_req, res) => {
    res.json(estimates);
  });

  app.post('/v1/estimates', (req: Request, res: Response) => {
    if (req.header('authorization') !== `Bearer ${opts.apiKey}`) {
      res.status(401).json({ error: 'invalid api key' });
      return;
    }
    const key = req.header('idempotency-key');
    if (!key) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }
    const retryAfter = takeToken();
    if (retryAfter !== null) {
      log(`429 for ${key}, retry after ${retryAfter}s`);
      res.status(429).set('retry-after', String(retryAfter)).json({ error: 'rate limit exceeded' });
      return;
    }

    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
    const existing = byKey.get(key);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        res.status(409).json({ error: 'Idempotency-Key was already used with a different payload' });
        return;
      }
      log(`replay for ${key} -> ${existing.estimateId}`);
      res.status(200).set('idempotent-replayed', 'true').json({ estimateId: existing.estimateId, status: existing.status });
      return;
    }

    if (random() < opts.failureRate) {
      log(`simulated 503 for ${key}`);
      res.status(503).json({ error: 'service temporarily unavailable' });
      return;
    }

    const parsed = EstimatePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'validation failed', issues: parsed.error.issues });
      return;
    }

    const est: StoredEstimate = {
      estimateId: `EST-${String(estimates.length + 1).padStart(5, '0')}`,
      externalId: parsed.data.externalId,
      payloadHash,
      status: 'accepted',
      createdAt: new Date().toISOString(),
      lineCount: parsed.data.lines.length,
    };
    byKey.set(key, est);
    estimates.push(est);
    schedulePosting(est);

    if (random() < opts.lostResponseRate) {
      log(`committed ${est.estimateId} but simulating a lost response (504)`);
      res.status(504).json({ error: 'gateway timeout' });
      return;
    }
    log(`accepted ${est.estimateId} (${est.lineCount} lines) for ${key}`);
    res.status(201).json({ estimateId: est.estimateId, status: est.status });
  });

  return {
    app,
    state: { estimates, byKey },
    /** Test helper: wait for queued webhook deliveries. */
    flushWebhooks: () => Promise.all(pendingWebhooks),
  };
}
