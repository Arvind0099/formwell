-- Timestamp (epoch ms) of the newest billing event applied to a user, so late, out-of-order
-- webhook deliveries can't overwrite newer subscription state.
ALTER TABLE users ADD COLUMN billing_event_at INTEGER;
