-- Additive single-use device invite codes (10-minute TTL) for fast QR / short-code onboarding.
CREATE TABLE IF NOT EXISTS device_invites(
  code text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES app_users(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
