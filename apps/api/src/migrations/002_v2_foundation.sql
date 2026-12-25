-- 002_v2_foundation.sql: Identity, RBAC, workspaces, KBs, document identity separation,
-- staging assets, metadata, parsing blocks, jobs, events, conversations, and question runs.

-- Identity & Auth (F10 / §3.2)
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  csrf_token text NOT NULL,
  user_agent text,
  ip_address text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  acl_revision bigint NOT NULL DEFAULT 1,
  retention_days int NOT NULL DEFAULT 90,
  diagnostic_logging boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  token_hash text NOT NULL UNIQUE,
  created_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT ARRAY['qa:ask', 'citations:read'],
  knowledge_base_ids uuid[],
  app_id uuid,
  created_by uuid REFERENCES users(id),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  tenant_id text NOT NULL,
  external_user_id text NOT NULL,
  local_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unmapped', 'deprovisioned')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, tenant_id, external_user_id)
);

CREATE TABLE IF NOT EXISTS external_acl_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  tenant_id text NOT NULL,
  external_principal_id text NOT NULL,
  external_principal_type text NOT NULL CHECK (external_principal_type IN ('user', 'group', 'department')),
  knowledge_base_id uuid,
  mapped_role text CHECK (mapped_role IN ('admin', 'editor', 'viewer')),
  active boolean NOT NULL DEFAULT true,
  last_sync_ok boolean NOT NULL DEFAULT false,
  last_sync_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, tenant_id, external_principal_id, knowledge_base_id)
);

CREATE TABLE IF NOT EXISTS acl_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid,
  revision bigint NOT NULL,
  reason text NOT NULL,
  actor_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_acl_rev_ws ON acl_revisions(workspace_id, revision DESC);

-- Knowledge bases & grants (F10)
CREATE TABLE IF NOT EXISTS knowledge_bases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT 'book',
  restricted boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  auto_publish boolean NOT NULL DEFAULT true,
  graph_enabled boolean NOT NULL DEFAULT false,
  active_index_revision_id uuid,
  active_policy_revision_id uuid,
  annotation_revision bigint NOT NULL DEFAULT 1,
  metadata_revision bigint NOT NULL DEFAULT 1,
  graph_revision bigint NOT NULL DEFAULT 0,
  acl_revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kb_ws ON knowledge_bases(workspace_id) WHERE NOT archived;

CREATE TABLE IF NOT EXISTS knowledge_base_grants (
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  granted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (knowledge_base_id, user_id)
);

-- Assets & staging assets (F04 orphan cleanup!)
CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  storage_key text NOT NULL UNIQUE,
  original_filename text NOT NULL,
  mime_type text NOT NULL,
  byte_size bigint NOT NULL,
  sha256 text NOT NULL,
  kind text NOT NULL DEFAULT 'original' CHECK (kind IN ('original', 'crop', 'export')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS staging_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  batch_id uuid,
  storage_key text NOT NULL UNIQUE,
  original_filename text NOT NULL,
  display_name text NOT NULL,
  format text NOT NULL,
  mime_type text NOT NULL,
  byte_size bigint NOT NULL,
  sha256 text NOT NULL,
  status text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'committed', 'deleted', 'expired')),
  expires_at timestamptz NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_staging_expire ON staging_assets(status, expires_at) WHERE status = 'staged';

-- Logical documents & legacy key mapping (F01)
CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  original_filename text,
  enabled boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_docs_kb ON documents(knowledge_base_id, updated_at DESC) WHERE NOT archived;

CREATE TABLE IF NOT EXISTS legacy_document_keys (
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  legacy_key text NOT NULL,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ambiguous boolean NOT NULL DEFAULT false,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (knowledge_base_id, legacy_key)
);

-- Extend versions table non-destructively (preserving legacy rows & IDs)
ALTER TABLE versions DROP CONSTRAINT IF EXISTS versions_status_check;
ALTER TABLE versions
  ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(id),
  ADD COLUMN IF NOT EXISTS knowledge_base_id uuid REFERENCES knowledge_bases(id),
  ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES documents(id),
  ADD COLUMN IF NOT EXISTS asset_id uuid REFERENCES assets(id),
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS original_filename text,
  ADD COLUMN IF NOT EXISTS chunk_strategy text NOT NULL DEFAULT 'structural',
  ADD COLUMN IF NOT EXISTS chunk_size int NOT NULL DEFAULT 800,
  ADD COLUMN IF NOT EXISTS chunk_overlap int NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS parse_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS index_revision_id uuid,
  ADD COLUMN IF NOT EXISTS graph_build_status text NOT NULL DEFAULT 'not_enabled',
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS uploaded_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_version_id uuid;
ALTER TABLE versions
  ADD CONSTRAINT versions_status_check
  CHECK (status IN ('queued', 'processing', 'ready', 'active', 'archived', 'failed', 'cancelled'));

-- Extend chunks table with evidenceOrigin, reviewStatus, engine & annotations (F03/F17)
ALTER TABLE chunks
  ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES documents(id),
  ADD COLUMN IF NOT EXISTS knowledge_base_id uuid REFERENCES knowledge_bases(id),
  ADD COLUMN IF NOT EXISTS parse_revision_id uuid,
  ADD COLUMN IF NOT EXISTS block_id text,
  ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS evidence_origin text NOT NULL DEFAULT 'native_text'
    CHECK (evidence_origin IN ('native_text', 'human_curated', 'ocr_text', 'vlm_description', 'graph_relation', 'synthesized_text')),
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'approved'
    CHECK (review_status IN ('unreviewed', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS engine text NOT NULL DEFAULT 'pinrag-doc-parser',
  ADD COLUMN IF NOT EXISTS engine_version text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS ocr_confidence double precision,
  ADD COLUMN IF NOT EXISTS crop_asset_id uuid REFERENCES assets(id),
  ADD COLUMN IF NOT EXISTS verifier text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS term_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS extra_keywords text[] NOT NULL DEFAULT ARRAY[]::text[];

-- Backfill default workspace & default KB for existing v1 data
INSERT INTO workspaces (id, slug, name, description)
VALUES ('00000000-0000-4000-8000-000000000001', 'default', '默认工作空间', '迁移生成的默认工作空间')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO knowledge_bases (id, workspace_id, name, description)
VALUES (
  '00000000-0000-4000-8000-000000000002',
  (SELECT id FROM workspaces WHERE slug = 'default'),
  '默认知识库',
  '迁移生成的默认知识库（保留历史 v1 key 映射）'
)
ON CONFLICT (id) DO NOTHING;

-- Backfill documents from distinct legacy keys
INSERT INTO documents (workspace_id, knowledge_base_id, display_name, original_filename)
SELECT DISTINCT
  (SELECT id FROM workspaces WHERE slug = 'default'),
  '00000000-0000-4000-8000-000000000002',
  v.key,
  NULL
FROM versions v
WHERE v.document_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM legacy_document_keys lk
    WHERE lk.knowledge_base_id = '00000000-0000-4000-8000-000000000002'
      AND lk.legacy_key = v.key
  );

INSERT INTO legacy_document_keys (knowledge_base_id, legacy_key, document_id, ambiguous, note)
SELECT
  d.knowledge_base_id,
  d.display_name,
  d.id,
  d.display_name = 'knowledge-document',
  CASE WHEN d.display_name = 'knowledge-document'
    THEN '历史中文文件名可能退化为 knowledge-document，请管理员核对后拆分'
    ELSE NULL
  END
FROM documents d
WHERE d.knowledge_base_id = '00000000-0000-4000-8000-000000000002'
ON CONFLICT (knowledge_base_id, legacy_key) DO NOTHING;

UPDATE versions v
SET
  workspace_id = COALESCE(v.workspace_id, (SELECT id FROM workspaces WHERE slug = 'default')),
  knowledge_base_id = COALESCE(v.knowledge_base_id, '00000000-0000-4000-8000-000000000002'),
  document_id = COALESCE(v.document_id, lk.document_id),
  display_name = COALESCE(v.display_name, v.key)
FROM legacy_document_keys lk
WHERE lk.knowledge_base_id = '00000000-0000-4000-8000-000000000002'
  AND lk.legacy_key = v.key
  AND v.document_id IS NULL;

UPDATE chunks c
SET
  document_id = COALESCE(c.document_id, v.document_id),
  knowledge_base_id = COALESCE(c.knowledge_base_id, v.knowledge_base_id)
FROM versions v
WHERE c.version_id = v.id
  AND (c.document_id IS NULL OR c.knowledge_base_id IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_per_document
  ON versions(document_id)
  WHERE status = 'active' AND document_id IS NOT NULL;

-- Metadata fields & revisions (F10)
CREATE TABLE IF NOT EXISTS metadata_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name text NOT NULL,
  label text NOT NULL,
  field_type text NOT NULL CHECK (field_type IN ('text', 'number', 'date', 'boolean', 'enum')),
  required boolean NOT NULL DEFAULT false,
  default_value jsonb,
  enum_options text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (knowledge_base_id, name)
);

CREATE TABLE IF NOT EXISTS document_metadata (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  field_id uuid NOT NULL REFERENCES metadata_fields(id) ON DELETE CASCADE,
  value jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, field_id)
);

CREATE TABLE IF NOT EXISTS metadata_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  actor_id uuid REFERENCES users(id),
  summary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Parse revisions, blocks & chunk annotations (F03/F04/F17)
CREATE TABLE IF NOT EXISTS parse_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid REFERENCES versions(id) ON DELETE CASCADE,
  staging_asset_id uuid REFERENCES staging_assets(id) ON DELETE SET NULL,
  engine text NOT NULL,
  engine_version text NOT NULL,
  schema_version int NOT NULL DEFAULT 2,
  complete boolean NOT NULL DEFAULT true,
  missing_pages int[] NOT NULL DEFAULT ARRAY[]::int[],
  warnings text[] NOT NULL DEFAULT ARRAY[]::text[],
  excel_diagnostics jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS parse_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parse_revision_id uuid NOT NULL REFERENCES parse_revisions(id) ON DELETE CASCADE,
  block_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('heading', 'paragraph', 'table', 'figure', 'list')),
  text text NOT NULL,
  location jsonb NOT NULL,
  reading_order int NOT NULL,
  evidence_origin text NOT NULL DEFAULT 'native_text',
  review_status text NOT NULL DEFAULT 'approved' CHECK (review_status IN ('unreviewed', 'approved', 'rejected')),
  ocr_confidence double precision,
  crop_asset_id uuid REFERENCES assets(id),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_parse_blocks_rev ON parse_blocks(parse_revision_id, reading_order);

CREATE TABLE IF NOT EXISTS chunk_annotations (
  chunk_id uuid PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  extra_keywords text[] NOT NULL DEFAULT ARRAY[]::text[],
  note text,
  revision bigint NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS annotation_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  chunk_id uuid REFERENCES chunks(id) ON DELETE SET NULL,
  revision bigint NOT NULL,
  actor_id uuid REFERENCES users(id),
  diff jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Import batches, jobs & durable event logs (F04 / §8.1 SSE)
CREATE TABLE IF NOT EXISTS import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'previewed', 'committed', 'cancelled')),
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid REFERENCES knowledge_bases(id) ON DELETE SET NULL,
  type text NOT NULL,
  target_id uuid,
  idempotency_key text UNIQUE,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled')),
  stage text NOT NULL DEFAULT 'queued',
  progress_current int NOT NULL DEFAULT 0,
  progress_total int NOT NULL DEFAULT 0,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  error_code text,
  error_message text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_jobs_ws ON jobs(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS job_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  attempt_number int NOT NULL,
  status text NOT NULL,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS event_logs (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel text NOT NULL,
  event_type text NOT NULL,
  resource_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_event_logs_channel ON event_logs(channel, seq);

CREATE TABLE IF NOT EXISTS job_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  stage text NOT NULL,
  message text NOT NULL,
  progress_current int,
  progress_total int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, seq);

-- Conversations, messages, question runs & decision sources (F07/F11)
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT '新对话',
  knowledge_base_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  app_id uuid,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conv_ws_user ON conversations(workspace_id, updated_at DESC) WHERE NOT archived;

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  resolved_query text,
  decision_id uuid REFERENCES decisions(id) ON DELETE SET NULL,
  request_id uuid,
  output_kind text NOT NULL DEFAULT 'gated_qa',
  status text,
  reason text,
  citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  calls jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);

CREATE TABLE IF NOT EXISTS question_runs (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  app_id uuid,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  decision_id uuid REFERENCES decisions(id) ON DELETE SET NULL,
  question_redacted text,
  question_raw text,
  resolved_query text,
  status text NOT NULL,
  gate_status text,
  gate_reason text,
  error_code text,
  model_profile text,
  index_revision_id uuid,
  policy_revision_id uuid,
  acl_revision bigint,
  query_rewrite_called boolean NOT NULL DEFAULT false,
  embedding_called boolean NOT NULL DEFAULT false,
  rerank_called boolean NOT NULL DEFAULT false,
  generation_called boolean NOT NULL DEFAULT false,
  input_tokens int,
  output_tokens int,
  estimated_cost_usd double precision,
  cost_is_estimate boolean NOT NULL DEFAULT false,
  duration_ms int NOT NULL DEFAULT 0,
  retry_count int NOT NULL DEFAULT 0,
  evidence_origins text[] NOT NULL DEFAULT ARRAY[]::text[],
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qruns_ws ON question_runs(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS decision_sources (
  decision_id uuid NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  chunk_id uuid NOT NULL,
  version_id uuid NOT NULL,
  evidence_origin text NOT NULL DEFAULT 'native_text',
  review_status text NOT NULL DEFAULT 'approved',
  rank_order int NOT NULL,
  PRIMARY KEY (decision_id, chunk_id)
);

CREATE TABLE IF NOT EXISTS retrieval_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_ids uuid[] NOT NULL,
  query text NOT NULL,
  policy jsonb NOT NULL,
  diagnostics jsonb NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
