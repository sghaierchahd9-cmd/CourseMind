import { pool } from "../db/pool.js";

const { rows } = await pool.query<{ question: string | null; answer: string; comment: string | null; provider: string | null }>(
  `SELECT a.content AS answer, a.comment, a.provider,
          (SELECT u.content FROM messages u
            WHERE u.conversation_id = a.conversation_id AND u.role = 'user' AND u.id < a.id
            ORDER BY u.id DESC LIMIT 1) AS question
     FROM messages a
    WHERE a.role = 'assistant' AND a.vote = -1
    ORDER BY a.id`,
);
const out = rows.map((r, i) => ({
  id: `u-${String(i + 1).padStart(3, "0")}`,
  course: "",
  must_contain: [] as string[],
  question: r.question ?? "",
  _provider: r.provider,
  _comment_utilisatrice: r.comment,
  _reponse_donnee: r.answer.slice(0, 400),
}));
console.log(JSON.stringify(out, null, 2));
await pool.end();