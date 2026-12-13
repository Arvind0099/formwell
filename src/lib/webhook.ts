import { hmacSha256Hex } from './crypto';

export interface WebhookPayload {
  event: 'submission.created' | 'webhook.test';
  form: { id: string; name: string };
  submission: { id: string; data: Record<string, string>; createdAt: number };
}

export interface DeliveryResult {
  ok: boolean;
  status: number | null;
  attempts: number;
  error: string | null;
}

const RETRY_DELAYS_MS = [0, 1000, 3000];
const REQUEST_TIMEOUT_MS = 8000;

/** Stripe-style signature: "t=<unix seconds>,v1=<hex hmac of `${t}.${body}`>". */
export async function signWebhook(secret: string, timestamp: number, body: string): Promise<string> {
  return `t=${timestamp},v1=${await hmacSha256Hex(secret, `${timestamp}.${body}`)}`;
}

function retryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function describeDelivery(result: DeliveryResult): string {
  if (result.ok) return `delivered (${result.status})`;
  return `failed after ${result.attempts} attempt${result.attempts === 1 ? '' : 's'}: ${result.error ?? result.status}`;
}

export async function deliverWebhook(
  url: string,
  secret: string,
  payload: WebhookPayload,
  options: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; appName?: string } = {},
): Promise<DeliveryResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const body = JSON.stringify(payload);
  let last: DeliveryResult = { ok: false, status: null, attempts: 0, error: null };
  for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
    if (delay) await sleep(delay);
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': `${options.appName ?? 'Formwell'}-Webhooks/1.0`,
          'X-Formwell-Event': payload.event,
          'X-Formwell-Signature': await signWebhook(secret, timestamp, body),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      last = { ok: response.ok, status: response.status, attempts: index + 1, error: response.ok ? null : `HTTP ${response.status}` };
      if (response.ok || !retryable(response.status)) return last;
    } catch (err) {
      last = { ok: false, status: null, attempts: index + 1, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return last;
}
