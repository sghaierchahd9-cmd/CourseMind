CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
  id         SERIAL PRIMARY KEY,
  title      TEXT NOT NULL,
  course     TEXT NOT NULL,
  chapter    TEXT,
  filename   TEXT NOT NULL,
  collection TEXT NOT NULL DEFAULT 'default',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  file_hash  TEXT
);

CREATE TABLE IF NOT EXISTS chunks (
  id          SERIAL PRIMARY KEY,
  document_id INT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  collection  TEXT NOT NULL DEFAULT 'default',
  course      TEXT NOT NULL,
  chapter     TEXT,
  page        INT,
  page_end    INT,
  position    INT NOT NULL,
  content     TEXT NOT NULL,
  embedding   vector(768),
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('french', content)) STORED
);

ALTER TABLE documents ADD COLUMN IF NOT EXISTS file_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS documents_file_uq
  ON documents (collection, course, filename);
CREATE INDEX IF NOT EXISTS chunks_embedding_idx
  ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS chunks_filter_idx ON chunks (collection, course, chapter);

CREATE TABLE IF NOT EXISTS conversations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title        TEXT,
  summary      TEXT,
  summary_upto BIGINT,
  settings     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,
  steps           JSONB,
  vote            SMALLINT CHECK (vote IN (-1, 1)),
  comment         TEXT,
  provider        TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS vote SMALLINT CHECK (vote IN (-1, 1));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS comment TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS provider TEXT;

CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages (conversation_id, id);
CREATE INDEX IF NOT EXISTS messages_downvote_idx ON messages (id) WHERE vote = -1;
