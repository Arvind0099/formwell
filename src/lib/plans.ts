/** Pricing plans. The single source of truth for limits; the landing page mirrors these numbers. */

export type PlanId = 'free' | 'pro' | 'business';

export interface Plan {
  id: PlanId;
  name: string;
  priceMonthly: number;
  monthlySubmissions: number;
  /** null = unlimited */
  maxForms: number | null;
  /** null = kept forever */
  retentionDays: number | null;
  aiSpamFilter: boolean;
  webhooks: boolean;
  apiAccess: boolean;
}

export const PLANS: Readonly<Record<PlanId, Plan>> = Object.freeze({
  free: {
    id: 'free', name: 'Free', priceMonthly: 0, monthlySubmissions: 100, maxForms: 3,
    retentionDays: 30, aiSpamFilter: false, webhooks: false, apiAccess: false,
  },
  pro: {
    id: 'pro', name: 'Pro', priceMonthly: 9, monthlySubmissions: 2_000, maxForms: null,
    retentionDays: 365, aiSpamFilter: true, webhooks: true, apiAccess: false,
  },
  business: {
    id: 'business', name: 'Business', priceMonthly: 29, monthlySubmissions: 20_000, maxForms: null,
    retentionDays: null, aiSpamFilter: true, webhooks: true, apiAccess: true,
  },
});

export function isPlanId(value: unknown): value is PlanId {
  return value === 'free' || value === 'pro' || value === 'business';
}

export function getPlan(id: string): Plan {
  return isPlanId(id) ? PLANS[id] : PLANS.free;
}

/** Billing period key in UTC, e.g. "2026-12". */
export function currentPeriod(now: number = Date.now()): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
