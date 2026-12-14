CREATE TABLE IF NOT EXISTS conversations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title         text,
  summary       text,      -- résumé glissant des anciens messages
  summary_upto  bigint,    -- id du dernier message
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS messages (
  id               bigserial PRIMARY KEY,
  conversation_id  uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role             text NOT NULL CHECK (role IN ('user', 'assistant')),
  content          text NOT NULL,
  steps            jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages (conversation_id, id);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS vote smallint CHECK (vote IN (-1, 1));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS comment text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS provider text;
CREATE INDEX IF NOT EXISTS messages_downvote_idx ON messages (id) WHERE vote = -1;