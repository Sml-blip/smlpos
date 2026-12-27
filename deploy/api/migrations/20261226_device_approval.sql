-- Additive only. Legacy devices have no proof and cannot authenticate until enrolled.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS credential_hash text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES devices(id);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS approved_at timestamptz;
CREATE TABLE IF NOT EXISTS device_requests(
 device_id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id),
 credential_hash text NOT NULL, name text NOT NULL, platform text NOT NULL,
 client_version text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now()
);
