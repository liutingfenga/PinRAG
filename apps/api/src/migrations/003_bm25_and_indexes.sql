-- 003_bm25_and_indexes.sql: ADR-001 Chinese BM25 inverted index & ADR-002 dimension-isolated pgvector index revisions

-- ADR-001: Inverted term statistics table for PostgreSQL-native BM25 (>5,000 chunks)
CREATE TABLE IF NOT EXISTS chunk_terms (
  chunk_id uuid NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  term text NOT NULL,
  tf int NOT NULL CHECK (tf > 0),
  PRIMARY KEY (chunk_id, term)
);
CREATE INDEX IF NOT EXISTS idx_chunk_terms_lookup ON chunk_terms(knowledge_base_id, term);
CREATE INDEX IF NOT EXISTS idx_chunk_terms_version ON chunk_terms(version_id);

-- ADR-002: Embedding index revisions with explicit dimension and strategy tracking
CREATE TABLE IF NOT EXISTS index_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  profile text NOT NULL,
  provider text,
  model text,
  dims int NOT NULL CHECK (dims >= 1 AND dims <= 4096),
  index_strategy text NOT NULL CHECK (index_strategy IN ('hnsw_vector', 'hnsw_halfvec', 'exact_scan')),
  hnsw_index_name text,
  no_approx_index_reason text,
  status text NOT NULL CHECK (status IN ('building', 'validating', 'active', 'superseded', 'failed')),
  doc_count int NOT NULL DEFAULT 0,
  chunk_count int NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_index_rev
  ON index_revisions(knowledge_base_id)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS chunk_embeddings (
  index_revision_id uuid NOT NULL REFERENCES index_revisions(id) ON DELETE CASCADE,
  chunk_id uuid NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  dims int NOT NULL CHECK (dims >= 1 AND dims <= 4096),
  embedding vector NOT NULL,
  PRIMARY KEY (index_revision_id, chunk_id)
);
CREATE INDEX IF NOT EXISTS idx_chunk_emb_version ON chunk_embeddings(index_revision_id, version_id);

-- Retrieval policy revisions (F05)
CREATE TABLE IF NOT EXISTS retrieval_policy_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_base_id uuid REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name text NOT NULL,
  revision int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  config jsonb NOT NULL,
  created_by uuid REFERENCES users(id),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
