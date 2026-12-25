-- 004_advanced_modules.sql: Evaluations (F08), Models (F09), Feedback/Observability (F11),
-- Data Sources (F12), Apps & PG Rate Limit (F13), Knowledge Graph (F14), Workflows (F15), Plugins (F16)

-- Models & encrypted secret refs (F09)
CREATE TABLE IF NOT EXISTS secret_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  key_version int NOT NULL DEFAULT 1,
  ciphertext text NOT NULL,
  mask text NOT NULL,
  created_by uuid REFERENCES users(id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS model_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('embedding', 'rerank', 'llm', 'query_rewrite', 'entity_extract', 'vision')),
  name text NOT NULL,
  provider text NOT NULL,
  endpoint_url text,
  model_name text NOT NULL,
  dims int,
  adapter_id text,
  secret_ref_id uuid REFERENCES secret_refs(id) ON DELETE SET NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT false,
  revision int NOT NULL DEFAULT 1,
  last_test_ok boolean,
  last_test_latency_ms int,
  last_test_error text,
  last_tested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS model_config_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_config_id uuid NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
  revision int NOT NULL,
  snapshot jsonb NOT NULL,
  actor_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Quality Evaluations (F08)
CREATE TABLE IF NOT EXISTS evaluation_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  is_demo_set boolean NOT NULL DEFAULT false,
  current_revision int NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS evaluation_set_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  set_id uuid NOT NULL REFERENCES evaluation_sets(id) ON DELETE CASCADE,
  revision int NOT NULL,
  case_count int NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (set_id, revision)
);

CREATE TABLE IF NOT EXISTS evaluation_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  set_id uuid NOT NULL REFERENCES evaluation_sets(id) ON DELETE CASCADE,
  question text NOT NULL,
  expected_status text NOT NULL CHECK (expected_status IN ('green', 'yellow', 'red')),
  expected_reason text,
  target_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  target_key text,
  expected_location jsonb,
  expected_fragment text,
  tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  source_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS evaluation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  set_id uuid NOT NULL REFERENCES evaluation_sets(id) ON DELETE CASCADE,
  set_revision int NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'invalidated')),
  invalidation_reasons text[] NOT NULL DEFAULT ARRAY[]::text[],
  metrics jsonb,
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS evaluation_run_snapshots (
  run_id uuid PRIMARY KEY REFERENCES evaluation_runs(id) ON DELETE CASCADE,
  corpus_versions jsonb NOT NULL,
  index_revision_id uuid,
  model_profile text NOT NULL,
  policy_revision_id uuid,
  workflow_revision_id uuid,
  annotation_revision bigint NOT NULL DEFAULT 0,
  metadata_revision bigint NOT NULL DEFAULT 0,
  graph_revision bigint NOT NULL DEFAULT 0,
  actor_user_id uuid,
  workspace_id uuid NOT NULL,
  knowledge_base_ids uuid[] NOT NULL,
  acl_revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS evaluation_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES evaluation_runs(id) ON DELETE CASCADE,
  case_id uuid,
  question text NOT NULL,
  expected_status text NOT NULL,
  actual_status text NOT NULL,
  actual_reason text NOT NULL,
  located boolean NOT NULL,
  version_error boolean NOT NULL DEFAULT false,
  missed_citation boolean NOT NULL DEFAULT false,
  pass boolean NOT NULL,
  request_id uuid,
  citation_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  duration_ms int NOT NULL DEFAULT 0,
  input_tokens int,
  output_tokens int,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- External Data Sources (F12)
CREATE TABLE IF NOT EXISTS data_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('web', 'file_url', 'server_dir', 'feishu_doc', 'feishu_sheet')),
  config jsonb NOT NULL,
  secret_ref_id uuid REFERENCES secret_refs(id) ON DELETE SET NULL,
  schedule_cron text,
  delete_policy text NOT NULL DEFAULT 'archive' CHECK (delete_policy IN ('archive', 'disable')),
  enabled boolean NOT NULL DEFAULT true,
  last_cursor text,
  acl_sync_status text NOT NULL DEFAULT 'unmapped_fail_closed',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS source_bindings (
  data_source_id uuid NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  external_id text NOT NULL,
  canonical_key text NOT NULL,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  last_digest text,
  etag text,
  last_modified text,
  deleted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (data_source_id, external_id)
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_source_id uuid NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  trigger_mode text NOT NULL DEFAULT 'manual',
  status text NOT NULL,
  added_count int NOT NULL DEFAULT 0,
  updated_count int NOT NULL DEFAULT 0,
  unchanged_count int NOT NULL DEFAULT 0,
  deleted_count int NOT NULL DEFAULT 0,
  failed_count int NOT NULL DEFAULT 0,
  error_stage text,
  error_message text,
  new_cursor text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS sync_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_run_id uuid NOT NULL REFERENCES sync_runs(id) ON DELETE CASCADE,
  external_id text NOT NULL,
  action text NOT NULL,
  document_id uuid,
  stage text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Applications, Publications, Shares & PG Atomic Rate Limiting (F13)
CREATE TABLE IF NOT EXISTS applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  welcome_message text NOT NULL DEFAULT '',
  suggested_questions text[] NOT NULL DEFAULT ARRAY[]::text[],
  knowledge_base_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  policy_revision_id uuid,
  workflow_revision_id uuid,
  required_capabilities text[] NOT NULL DEFAULT ARRAY[]::text[],
  access_mode text NOT NULL DEFAULT 'authenticated' CHECK (access_mode IN ('authenticated', 'guest_public')),
  allowed_origins text[] NOT NULL DEFAULT ARRAY[]::text[],
  rate_limit_per_min int NOT NULL DEFAULT 60,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'disabled')),
  revision int NOT NULL DEFAULT 1,
  active_publication_id uuid,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  revision int NOT NULL,
  snapshot jsonb NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, revision)
);

CREATE TABLE IF NOT EXISTS app_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES app_revisions(id),
  token text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'superseded')),
  published_by uuid REFERENCES users(id),
  published_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS share_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  allowed_origins text[] NOT NULL DEFAULT ARRAY[]::text[],
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);

-- Entity Knowledge Graph (F14)
CREATE TABLE IF NOT EXISTS graph_builds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  version_id uuid REFERENCES versions(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('not_enabled', 'queued', 'building', 'ready', 'failed', 'stale')),
  graph_revision bigint NOT NULL DEFAULT 0,
  entity_count int NOT NULL DEFAULT 0,
  relation_count int NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS graph_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  actor_id uuid REFERENCES users(id),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name text NOT NULL,
  entity_type text NOT NULL,
  description text NOT NULL DEFAULT '',
  merged_into_id uuid REFERENCES entities(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_entities_kb ON entities(knowledge_base_id, name);

CREATE TABLE IF NOT EXISTS entity_aliases (
  entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  alias text NOT NULL,
  PRIMARY KEY (entity_id, alias)
);

CREATE TABLE IF NOT EXISTS relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  source_entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  target_entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  relation_type text NOT NULL,
  description text NOT NULL DEFAULT '',
  review_status text NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS graph_supports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  entity_id uuid REFERENCES entities(id) ON DELETE CASCADE,
  relation_id uuid REFERENCES relations(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  chunk_id uuid NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  evidence_snippet text NOT NULL,
  verified_verbatim boolean NOT NULL DEFAULT false,
  review_status text NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Visual Workflows & Side-Effect Ledger (F15)
CREATE TABLE IF NOT EXISTS workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  draft_graph jsonb NOT NULL,
  published_revision_id uuid,
  revision int NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workflow_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  revision int NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
  graph jsonb NOT NULL,
  plugin_pins jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_by uuid REFERENCES users(id),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, revision)
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  revision_id uuid REFERENCES workflow_revisions(id) ON DELETE SET NULL,
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  status text NOT NULL,
  output_kind text NOT NULL DEFAULT 'general_generation',
  input jsonb NOT NULL DEFAULT '{}'::jsonb,
  output jsonb,
  error text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS node_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  node_type text NOT NULL,
  status text NOT NULL,
  input jsonb,
  output jsonb,
  duration_ms int NOT NULL DEFAULT 0,
  error text,
  dispatch_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workflow_checkpoints (
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, node_id)
);

CREATE TABLE IF NOT EXISTS dispatch_ledger (
  dispatch_id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'uncertain')),
  result_summary jsonb,
  error text,
  verified_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workflow_triggers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  trigger_type text NOT NULL CHECK (trigger_type IN ('manual', 'api', 'app', 'webhook', 'schedule')),
  token_hash text UNIQUE,
  secret_ref_id uuid REFERENCES secret_refs(id) ON DELETE SET NULL,
  schedule_cron text,
  enabled boolean NOT NULL DEFAULT true,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS webhook_nonces (
  trigger_id uuid NOT NULL REFERENCES workflow_triggers(id) ON DELETE CASCADE,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (trigger_id, nonce)
);

-- Plugins & Sandbox Market (F16)
CREATE TABLE IF NOT EXISTS plugin_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  url text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plugin_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plugin_id text NOT NULL,
  version text NOT NULL,
  manifest jsonb NOT NULL,
  sha256_digest text NOT NULL,
  source_id uuid REFERENCES plugin_sources(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plugin_id, version)
);

CREATE TABLE IF NOT EXISTS plugin_installs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  plugin_id text NOT NULL,
  version text NOT NULL,
  previous_version text,
  status text NOT NULL CHECK (status IN ('installed', 'enabled', 'disabled', 'upgrading', 'failed', 'removed')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_ref_id uuid REFERENCES secret_refs(id) ON DELETE SET NULL,
  sha256_digest text NOT NULL,
  installed_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plugin_grants (
  install_id uuid NOT NULL REFERENCES plugin_installs(id) ON DELETE CASCADE,
  permission text NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  granted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (install_id, permission)
);

CREATE TABLE IF NOT EXISTS plugin_invocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  install_id uuid NOT NULL REFERENCES plugin_installs(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  plugin_version text NOT NULL,
  status text NOT NULL,
  input_summary jsonb,
  output_summary jsonb,
  error text,
  duration_ms int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Feedback, Audit, Rollups & Exports (F11)
CREATE TABLE IF NOT EXISTS feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  request_id uuid,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  rating text CHECK (rating IN ('up', 'down')),
  category text,
  comment text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'dismissed')),
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  resolution_note text,
  followup_result text,
  converted_case_id uuid REFERENCES evaluation_cases(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_ws ON audit_events(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS metric_rollups (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bucket_hour timestamptz NOT NULL,
  metric_name text NOT NULL,
  metric_value double precision NOT NULL,
  PRIMARY KEY (workspace_id, bucket_hour, metric_name)
);

CREATE TABLE IF NOT EXISTS export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL,
  format text NOT NULL CHECK (format IN ('json', 'csv', 'markdown')),
  status text NOT NULL,
  asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
