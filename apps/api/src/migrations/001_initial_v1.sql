-- 001_initial_v1.sql: Idempotent legacy v1 baseline (preserves existing IDs and rows)
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS versions (
  id uuid PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  key text NOT NULL,
  digest text NOT NULL,
  format text NOT NULL,
  headers int NOT NULL,
  profile text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'active', 'archived', 'failed')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON versions(key) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES versions(id),
  text text NOT NULL,
  location jsonb NOT NULL,
  embedding vector NOT NULL
);
CREATE INDEX IF NOT EXISTS by_version ON chunks(version_id);

CREATE TABLE IF NOT EXISTS decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL,
  reason text NOT NULL,
  generated boolean NOT NULL,
  citations uuid[] NOT NULL
);
