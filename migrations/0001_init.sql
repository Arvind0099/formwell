-- Formwell schema v1. All timestamps are Unix epoch milliseconds.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  email_verified_at INTEGER,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'business')),
  billing_customer_id TEXT,
  billing_subscription_id TEXT,
  billing_status TEXT,
  billing_portal_url TEXT,
  plan_renews_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- SHA-256 of the cookie token; the raw token is never stored
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  ip_hash TEXT,
  user_agent TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE email_tokens (
  id TEXT PRIMARY KEY,                 -- SHA-256 of the emailed token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_email_tokens_user ON email_tokens(user_id, purpose);

CREATE TABLE forms (
  id TEXT PRIMARY KEY,                 -- public id, appears in the endpoint URL
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  notify_email INTEGER NOT NULL DEFAULT 1,
  redirect_url TEXT,
  allowed_origins TEXT NOT NULL DEFAULT '',
  webhook_url TEXT,
  webhook_secret TEXT NOT NULL,
  ai_spam_filter INTEGER NOT NULL DEFAULT 0,
  turnstile_secret TEXT,
  submission_count INTEGER NOT NULL DEFAULT 0,
  last_submission_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_forms_user ON forms(user_id, created_at);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  data TEXT NOT NULL,                  -- JSON object of submitted fields
  is_spam INTEGER NOT NULL DEFAULT 0,
  spam_reason TEXT,
  ip_hash TEXT,
  user_agent TEXT,
  referrer TEXT,
  country TEXT,
  webhook_status TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_submissions_form ON submissions(form_id, is_spam, created_at DESC);
CREATE INDEX idx_submissions_created ON submissions(created_at);

CREATE TABLE usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period TEXT NOT NULL,                -- YYYY-MM (UTC)
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, period)
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,       -- SHA-256 of the key; shown to the user once
  prefix TEXT NOT NULL,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_api_keys_user ON api_keys(user_id);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  ip_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_user ON audit_log(user_id, created_at DESC);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_rate_limits_expires ON rate_limits(expires_at);

CREATE TABLE billing_events (
  id TEXT PRIMARY KEY,                 -- provider event hash, for idempotency
  event_name TEXT NOT NULL,
  user_id TEXT,
  created_at INTEGER NOT NULL
);
