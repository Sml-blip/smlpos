DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'app_users'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE app_users DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE app_users ADD CONSTRAINT app_users_role_check CHECK (role IN ('admin','manager','cashier','boss'));
END $$;

CREATE TABLE IF NOT EXISTS print_jobs (
  id UUID PRIMARY KEY,
  device_id UUID NOT NULL,
  user_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('thermal','a4')),
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','printed','failed')),
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  printed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS print_jobs_pending_idx ON print_jobs(status, created_at);
