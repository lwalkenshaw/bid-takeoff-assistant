import { EstimatePayloadSchema, type EstimatePayload } from '@bta/shared';

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 8000 };

export interface AttemptInfo {
  attempt: number;
  outcome: 'success' | 'retry' | 'fatal';
  status: number | null;
  delayMs: number | null;
  message: string;
}

export interface SageClientOptions {
  baseUrl: string;
  apiKey: string;
  policy?: RetryPolicy;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onAttempt?: (info: AttemptInfo) => void;
}

export class SageApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
    readonly attempts: number,
  ) {
    super(message);
  }
}

export interface CreateEstimateResult {
  estimateId: string;
  status: string;
  attempts: number;
  replayed: boolean;
}

export const SAGE_CLIENT = Symbol('SAGE_CLIENT');

/**
 * Thin, deterministic client for the accounting system.
 *
 * - The same Idempotency-Key is sent on every retry, so a request that timed out after the
 *   server committed it cannot create a duplicate estimate.
 * - 429 honours Retry-After; 5xx and network errors back off exponentially with jitter.
 * - Validation errors (4xx) are never retried: retrying a bad payload just burns rate limit.
 */
export class SageClient {
  private readonly policy: RetryPolicy;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly opts: SageClientOptions) {
    this.policy = opts.policy ?? DEFAULT_RETRY;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
  }

  /** Same client, different progress listener (one per sync run). */
  withAttemptListener(onAttempt: (info: AttemptInfo) => void): SageClient {
    return new SageClient({ ...this.opts, onAttempt });
  }

  backoff(attempt: number): number {
    const exp = Math.min(this.policy.maxDelayMs, this.policy.baseDelayMs * 2 ** (attempt - 1));
    return Math.round(exp * (0.5 + this.random() * 0.5));
  }

  async createEstimate(payload: EstimatePayload, idempotencyKey: string): Promise<CreateEstimateResult> {
    const body = JSON.stringify(EstimatePayloadSchema.parse(payload));
    const report = (info: AttemptInfo) => this.opts.onAttempt?.(info);

    for (let attempt = 1; attempt <= this.policy.maxAttempts; attempt++) {
      let status: number | null = null;
      let retryAfterMs: number | null = null;
      let message: string;
      try {
        const res = await this.fetchImpl(`${this.opts.baseUrl}/v1/estimates`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.opts.apiKey}`,
            'idempotency-key': idempotencyKey,
          },
          body,
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
        });
        status = res.status;
        const text = await res.text();
        if (res.ok) {
          const data = JSON.parse(text);
          report({ attempt, outcome: 'success', status, delayMs: null, message: `accepted as ${data.estimateId}` });
          return {
            estimateId: data.estimateId,
            status: data.status,
            attempts: attempt,
            replayed: res.headers.get('idempotent-replayed') === 'true',
          };
        }
        message = `HTTP ${status}: ${text.slice(0, 300)}`;
        const retryable = status === 429 || status >= 500;
        if (!retryable) {
          report({ attempt, outcome: 'fatal', status, delayMs: null, message });
          throw new SageApiError(message, status, false, attempt);
        }
        const header = res.headers.get('retry-after');
        if (status === 429 && header && !Number.isNaN(Number(header))) {
          retryAfterMs = Math.min(Number(header) * 1000, 60_000);
        }
      } catch (err) {
        if (err instanceof SageApiError) throw err;
        message = `network error: ${(err as Error).message}`;
      }

      if (attempt === this.policy.maxAttempts) {
        report({ attempt, outcome: 'fatal', status, delayMs: null, message });
        throw new SageApiError(`Gave up after ${attempt} attempts. Last error: ${message}`, status, true, attempt);
      }
      const delayMs = retryAfterMs ?? this.backoff(attempt);
      report({ attempt, outcome: 'retry', status, delayMs, message });
      await this.sleep(delayMs);
    }
    throw new Error('unreachable');
  }
}
