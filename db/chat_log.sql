CREATE TABLE IF NOT EXISTS chat_log (
  id         uuid PRIMARY KEY,
  user_id    text NOT NULL,
  question   text NOT NULL,
  answer     text NOT NULL,
  provider   text NOT NULL,
  steps      jsonb NOT NULL DEFAULT '[]',
  vote       smallint CHECK (vote IN (-1, 1)),
  comment    text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_log_user_idx ON chat_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS chat_log_down_idx ON chat_log (created_at DESC) WHERE vote = -1;
-- ajoute à la table messages ce qu'il faut pour les retours (plus de table chat_log)
ALTER TABLE messages ADD COLUMN IF NOT EXISTS vote     smallint CHECK (vote IN (-1, 1));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS comment  text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS provider text;
CREATE INDEX IF NOT EXISTS messages_downvote_idx ON messages (id) WHERE vote = -1;
CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages (conversation_id, id);