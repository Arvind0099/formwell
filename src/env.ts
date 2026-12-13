import type { UserRow } from './db/users';

/** Bindings and configuration available to the Worker. Optional values degrade features gracefully. */
export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  AI?: Ai;
  APP_NAME: string;
  /** Public origin, e.g. https://formwell.app. Falls back to the request origin. */
  APP_URL?: string;
  /** Sender for transactional email, e.g. "Formwell <hello@formwell.app>". */
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  /** Secret salt used to hash IP addresses before they are stored. */
  IP_SALT?: string;
  LEMONSQUEEZY_WEBHOOK_SECRET?: string;
  LS_CHECKOUT_PRO?: string;
  LS_CHECKOUT_BUSINESS?: string;
  LS_VARIANT_PRO?: string;
  LS_VARIANT_BUSINESS?: string;
}

export type AppVariables = {
  user: UserRow;
  sessionId: string;
};

export type AppEnv = { Bindings: Env; Variables: AppVariables };
