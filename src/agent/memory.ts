// src/agent/memory.ts — historique de conversation dans Postgres + résumé glissant
import { pool } from "../db/pool.js";
import type { ChatMessage, Context, LlmProvider, Step } from "../llm/llm.js";

const WINDOW = 10;       // messages récents toujours envoyés tels quels
const SUMMARY_BATCH = 6; // on ne résume que par paquets de 6 (pas un appel LLM à chaque tour)

type Row = { id: number; role: "user" | "assistant"; content: string };

export async function createConversation(firstQuestion: string, settings?: object): Promise<string> {
  const title = firstQuestion.length > 60 ? firstQuestion.slice(0, 57) + "…" : firstQuestion;
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO conversations (title, settings) VALUES ($1, $2::jsonb) RETURNING id",
    [title, JSON.stringify(settings ?? {})],
  );
  return rows[0]!.id;
}

export async function saveMessage(
  conversationId: string, role: ChatMessage["role"], content: string, steps?: Step[],
): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO messages (conversation_id, role, content, steps)
     VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
    [conversationId, role, content, steps ? JSON.stringify(steps) : null],
  );
  await pool.query("UPDATE conversations SET updated_at = now() WHERE id = $1", [conversationId]);
  return rows[0]!.id;
}

/** Contexte = résumé + TOUS les messages pas encore résumés (entre WINDOW et WINDOW+BATCH-1). */
export async function loadContext(conversationId: string): Promise<Context> {
  const conv = await pool.query<{ summary: string | null; summary_upto: number | null }>(
    "SELECT summary, summary_upto FROM conversations WHERE id = $1", [conversationId],
  );
  if (conv.rows.length === 0) throw new Error(`Conversation ${conversationId} introuvable`);
  const { summary, summary_upto } = conv.rows[0]!;

  const { rows } = await pool.query<Row>(
    `SELECT id, role, content FROM messages
      WHERE conversation_id = $1 AND id > $2 ORDER BY id`,
    [conversationId, summary_upto ?? 0],
  );
  return { summary, history: alternate(rows) };
}

/**
 * À appeler APRÈS avoir enregistré la réponse. Quand assez de vieux messages s'accumulent,
 * on les fond dans le résumé (un seul appel LLM pour SUMMARY_BATCH messages).
 */
export async function maybeSummarize(
  conversationId: string,
  llm: LlmProvider,
  model?: string,
): Promise<boolean> {
  const conv = await pool.query<{ summary: string | null; summary_upto: number | null }>(
    "SELECT summary, summary_upto FROM conversations WHERE id = $1", [conversationId],
  );
  const { summary, summary_upto } = conv.rows[0]!;
  const { rows } = await pool.query<Row>(
    `SELECT id, role, content FROM messages
      WHERE conversation_id = $1 AND id > $2 ORDER BY id`,
    [conversationId, summary_upto ?? 0],
  );
  if (rows.length < WINDOW + SUMMARY_BATCH) return false;

  // On garde les WINDOW derniers ; le contexte gardé doit commencer par une question
  let cut = rows.length - WINDOW;
  while (cut < rows.length && rows[cut]!.role !== "user") cut++;
  const old = rows.slice(0, cut);
  if (old.length === 0) return false;

  const transcript = old.map((m) => `${m.role === "user" ? "Étudiant" : "Assistant"} : ${m.content}`).join("\n\n");
  const newSummary = await llm.complete(
`Tu mets à jour le résumé d'une conversation de révision entre un étudiant et un assistant.

Résumé actuel :
${summary ?? "(aucun)"}

Nouveaux échanges à intégrer :
${transcript}

Écris le résumé mis à jour en 150 mots maximum : matières et chapitres abordés, questions posées,
points expliqués (garde les citations [matière chapNN p.X] importantes), et ce que l'étudiant
 n'a pas encore compris ou veut approfondir. Réponds uniquement avec le résumé.`,
    model,
  );
  if (!newSummary) return false;

  await pool.query(
    "UPDATE conversations SET summary = $1, summary_upto = $2 WHERE id = $3",
    [newSummary, old.at(-1)!.id, conversationId],
  );
  return true;
}

/** Retire les questions restées sans réponse (ex : erreur LLM) pour garder user/assistant alternés. */
function alternate(rows: Row[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const r of rows) {
    if (out.length === 0 && r.role === "assistant") continue; // doit commencer par une question
    if (out.at(-1)?.role === r.role) out.pop();               // garde le plus récent des deux
    out.push({ role: r.role, content: r.content });
  }
  if (out.at(-1)?.role === "user") out.pop(); // question en cours = passée à part
  return out;
}