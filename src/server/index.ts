import express from "express";
import path from "node:path";
import { mkdir, open, readdir, realpath, unlink } from "node:fs/promises";
import { z } from "zod";
import { connectCoursemind } from "../mcp/client.js";
import { getProvider, type LlmProvider, type ProviderName } from "../llm/llm.js";
import { pool } from "../db/pool.js";
import { citations } from "../agent/scoring.js";
import { createConversation, loadContext, maybeSummarize, saveMessage } from "../agent/memory.js";
import {
  ChatSettingsPatchSchema,
  defaultProvider,
  resolveChatSettings,
  type ChatSettings,
  type ChatSettingsPatch,
} from "../agent/chatSettings.js";
import { config } from "../config.js";
import {
  GetChapterArgs,
  GetChapterOutput,
  GetQuizMaterialOutput,
  IngestPdfArgs,
  IngestPdfOutput,
  Quiz,
  formatCitation,
} from "../tools/schemas.js";
import { ToolInputError } from "../tools/errors.js";
import {
  createPdfUploadTarget,
  hasPdfSignature,
  MAX_PDF_UPLOAD_BYTES,
  PdfUploadMetadata,
} from "./pdfUpload.js";

const mcp = await connectCoursemind();
const providerCache = new Map<ProviderName, Promise<LlmProvider>>();
const fallbackName = process.env.LLM_FALLBACK;
const defaultProviderName = defaultProvider(process.env.LLM_PROVIDER);

function providerFor(name: ProviderName): Promise<LlmProvider> {
  let provider = providerCache.get(name);
  if (!provider) {
    provider = getProvider(name);
    providerCache.set(name, provider);
  }
  return provider;
}

const defaultSettings = resolveChatSettings({}, undefined, {
  provider: defaultProviderName,
  model: process.env[defaultProviderName === "gemini" ? "GEMINI_MODEL" : "GROQ_MODEL"] || undefined,
});

const transient = /429|quota|rate|RESOURCE_EXHAUSTED|50\d|UNAVAILABLE|timeout|ECONNRESET|fetch failed/i;

async function ask(
  context: Awaited<ReturnType<typeof loadContext>>,
  question: string,
  settings: ChatSettings,
) {
  const primary = await providerFor(settings.provider);
  try {
    return await primary.answer(context, question, mcp, settings);
  } catch (error) {
    if (!fallbackName || fallbackName === settings.provider || !transient.test(String((error as Error).message))) {
      throw error;
    }
    const backup = await providerFor(defaultProvider(fallbackName));
    console.error(`${primary.name} indisponible, bascule sur ${backup.name}`);
    const { model: _model, ...fallbackSettings } = settings;
    return backup.answer(context, question, mcp, fallbackSettings);
  }
}

async function summarizeInBackground(conversationId: string, settings: ChatSettings) {
  const providerNames = [settings.provider, fallbackName]
    .filter((name): name is string => Boolean(name))
    .map(defaultProvider)
    .filter((name, index, list) => list.indexOf(name) === index);
  for (const name of providerNames) {
    try {
      const llm = await providerFor(name);
      await maybeSummarize(
        conversationId,
        llm,
        name === settings.provider ? settings.model ?? undefined : undefined,
      );
      return;
    } catch (error) {
      console.error(`Résumé impossible avec ${name} : ${(error as Error).message.slice(0, 120)}`);
    }
  }
}

const uniqueSources = (text: string) => [
  ...new Map(citations(text).map((source) => [
    `${source.course}|${source.chapter}|${source.page}|${source.pageEnd}`,
    source,
  ])).values(),
];

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.resolve("src/server/public")));

const IdParam = z.string().uuid();
const titleSchema = z.string().trim().min(1).max(80);

function settingsFromStore(value: unknown): ChatSettings {
  return resolveChatSettings(ChatSettingsPatchSchema.parse(value ?? {}), undefined, defaultSettings);
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const result = await mcp.callTool({ name, arguments: args });
  if (result.isError) {
    const message = (result.content as { type: string; text?: string }[])
      .map((item) => item.text ?? "")
      .join("\n");
    throw new ToolInputError(message || `L'outil ${name} a échoué.`);
  }
  if (!result.structuredContent) throw new Error(`L'outil ${name} n'a renvoyé aucun résultat structuré.`);
  return result.structuredContent;
}

async function pdfFiles(directory = config.paths.data, prefix = ""): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await pdfFiles(fullPath, relative));
    else if (entry.isFile() && /\.pdf$/i.test(entry.name)) files.push(relative);
  }
  return files.sort((a, b) => a.localeCompare(b));
}

function respondError(res: express.Response, error: unknown, label: string) {
  if (error instanceof ToolInputError || error instanceof z.ZodError) {
    res.status(400).json({ error: error.message });
    return;
  }
  if ((error as { code?: string }).code === "22P02" || /introuvable/i.test(String((error as Error).message))) {
    res.status(404).json({ error: "Ressource introuvable." });
    return;
  }
  console.error(`${label} :`, (error as Error).message);
  res.status(500).json({ error: "Erreur interne." });
}

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, provider: defaultProviderName, fallback: fallbackName ?? null });
  } catch {
    res.status(503).json({ ok: false });
  }
});

app.get("/api/config", (_req, res) => {
  res.json({
    defaults: defaultSettings,
    models: {
      gemini: process.env.GEMINI_MODEL ?? "",
      groq: process.env.GROQ_MODEL ?? "",
    },
  });
});

app.get("/api/courses", async (_req, res) => {
  try {
    res.json(await callTool("list_courses"));
  } catch (error) {
    respondError(res, error, "liste des matières");
  }
});

app.get("/api/pdf-files", async (_req, res) => {
  try {
    res.json({ files: await pdfFiles() });
  } catch (error) {
    respondError(res, error, "liste des PDF");
  }
});

app.get("/api/citations", async (req, res) => {
  const query = GetChapterArgs.safeParse({
    course: req.query.course,
    chapter: req.query.chapter,
    from_page: Number(req.query.page),
    to_page: Number(req.query.page),
  });
  if (!query.success) {
    res.status(400).json({ error: "Référence de citation invalide." });
    return;
  }
  try {
    const chapter = z.object(GetChapterOutput).parse(await callTool("get_chapter", query.data));
    res.json({
      citation: `[${query.data.course} ${query.data.chapter} p.${query.data.from_page}]`,
      title: chapter.title,
      sections: chapter.sections,
    });
  } catch (error) {
    respondError(res, error, "consultation de citation");
  }
});

app.get("/api/conversations", async (req, res) => {
  const course = typeof req.query.course === "string" ? req.query.course : undefined;
  if (course && !/^[a-z0-9_]+$/.test(course)) {
    res.status(400).json({ error: "Filtre de matière invalide." });
    return;
  }
  try {
    const params: unknown[] = [];
    const filter = course ? `WHERE settings->>'course' = $${params.push(course)}` : "";
    const { rows } = await pool.query(
      `SELECT id, title, updated_at, settings FROM conversations ${filter} ORDER BY updated_at DESC LIMIT 50`,
      params,
    );
    res.json(rows.map((row) => ({ ...row, settings: settingsFromStore(row.settings) })));
  } catch (error) {
    respondError(res, error, "liste des conversations");
  }
});

app.post("/api/conversations", async (req, res) => {
  const bodySchema = z.object({
    title: titleSchema.optional(),
    settings: ChatSettingsPatchSchema.optional(),
  }).strict();
  const body = bodySchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Conversation ou configuration invalide." });
    return;
  }
  try {
    const settings = resolveChatSettings(body.data.settings, undefined, defaultSettings);
    const id = await createConversation(body.data.title ?? "Nouvelle conversation", settings);
    if (body.data.title) await pool.query("UPDATE conversations SET title = $1 WHERE id = $2", [body.data.title, id]);
    res.status(201).json({ id, title: body.data.title ?? "Nouvelle conversation", settings });
  } catch (error) {
    respondError(res, error, "création de conversation");
  }
});

app.get("/api/conversations/:id/messages", async (req, res) => {
  const id = IdParam.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Identifiant invalide." });
    return;
  }
  try {
    const conversation = await pool.query(
      "SELECT id, title, summary, settings FROM conversations WHERE id = $1",
      [id.data],
    );
    if (!conversation.rows[0]) {
      res.status(404).json({ error: "Conversation introuvable." });
      return;
    }
    const { rows } = await pool.query<{
      id: number;
      role: string;
      content: string;
      vote: number | null;
      provider: string | null;
      created_at: Date;
    }>(
      "SELECT id, role, content, vote, provider, created_at FROM messages WHERE conversation_id = $1 ORDER BY id",
      [id.data],
    );
    const conv = conversation.rows[0];
    res.json({
      conversation: {
        id: conv.id,
        title: conv.title,
        summary: conv.summary,
        settings: settingsFromStore(conv.settings),
      },
      messages: rows.map((message) => ({
        ...message,
        sources: message.role === "assistant" ? uniqueSources(message.content) : [],
      })),
    });
  } catch (error) {
    respondError(res, error, "chargement de conversation");
  }
});

app.patch("/api/conversations/:id", async (req, res) => {
  const id = IdParam.safeParse(req.params.id);
  const bodySchema = z.object({
    title: titleSchema.optional(),
    settings: ChatSettingsPatchSchema.optional(),
  }).strict();
  const body = bodySchema.safeParse(req.body);
  if (!id.success || !body.success || (!body.data.title && !body.data.settings)) {
    res.status(400).json({ error: "Modification de conversation invalide." });
    return;
  }
  try {
    const { rows } = await pool.query<{ settings: unknown }>(
      "SELECT settings FROM conversations WHERE id = $1",
      [id.data],
    );
    if (!rows[0]) {
      res.status(404).json({ error: "Conversation introuvable." });
      return;
    }
    const settings = body.data.settings
      ? resolveChatSettings(body.data.settings, settingsFromStore(rows[0].settings), defaultSettings)
      : settingsFromStore(rows[0].settings);
    const updated = await pool.query(
      `UPDATE conversations SET
         title = COALESCE($1, title),
         settings = $2::jsonb,
         updated_at = now()
       WHERE id = $3
       RETURNING id, title`,
      [body.data.title ?? null, JSON.stringify(settings), id.data],
    );
    res.json({ ...updated.rows[0], settings });
  } catch (error) {
    respondError(res, error, "modification de conversation");
  }
});

const ChatBody = z.object({
  message: z.string().trim().min(2).max(1000).optional(),
  question: z.string().trim().min(2).max(1000).optional(),
  conversationId: z.string().uuid().optional(),
  settings: ChatSettingsPatchSchema.optional(),
}).strict().refine((body) => Boolean(body.message ?? body.question), {
  message: "Un message est requis.",
});

app.post("/api/chat", async (req, res) => {
  const body = ChatBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Message ou configuration invalide." });
    return;
  }
  const question = body.data.message ?? body.data.question!;
  let activeConversationId = body.data.conversationId;
  try {
    let conversationId = activeConversationId;
    let settings: ChatSettings;
    if (conversationId) {
      const result = await pool.query<{ settings: unknown }>(
        "SELECT settings FROM conversations WHERE id = $1",
        [conversationId],
      );
      if (!result.rows[0]) {
        res.status(404).json({ error: "Conversation introuvable." });
        return;
      }
      settings = body.data.settings
        ? resolveChatSettings(body.data.settings, settingsFromStore(result.rows[0].settings), defaultSettings)
        : settingsFromStore(result.rows[0].settings);
      if (body.data.settings) {
        await pool.query("UPDATE conversations SET settings = $1::jsonb WHERE id = $2", [
          JSON.stringify(settings),
          conversationId,
        ]);
      }
    } else {
      settings = resolveChatSettings(body.data.settings, undefined, defaultSettings);
      conversationId = await createConversation(question, settings);
    }
    activeConversationId = conversationId;

    let context = await loadContext(conversationId);
    if (!settings.memoryEnabled) context = { summary: null, history: [] };
    await saveMessage(conversationId, "user", question);
    const answer = await ask(context, question, settings);
    const messageId = await saveMessage(conversationId, "assistant", answer.text, answer.steps);
    await pool.query("UPDATE messages SET provider = $1 WHERE id = $2", [answer.provider, messageId]);
    if (settings.summarize && settings.memoryEnabled) void summarizeInBackground(conversationId, settings);
    res.json({
      conversationId,
      messageId,
      answer: answer.text,
      sources: uniqueSources(answer.text),
      provider: answer.provider,
      settings,
    });
  } catch (error) {
    if ((error as { code?: string }).code === "22P02" || /introuvable/i.test(String((error as Error).message))) {
      res.status(404).json({ error: "Conversation introuvable." });
      return;
    }
    console.error("chat :", (error as Error).message);
    res.status(503).json({
      error: "Le service est momentanément indisponible. Réessaie dans une minute.",
      ...(activeConversationId ? { conversationId: activeConversationId } : {}),
    });
  }
});

app.delete("/api/conversations/:id", async (req, res) => {
  const id = IdParam.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Identifiant invalide." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM messages WHERE conversation_id = $1", [id.data]);
    const deleted = await client.query("DELETE FROM conversations WHERE id = $1", [id.data]);
    await client.query("COMMIT");
    res.status(deleted.rowCount ? 200 : 404).json({ ok: Boolean(deleted.rowCount) });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    respondError(res, error, "suppression de conversation");
  } finally {
    client.release();
  }
});

app.post("/api/ingestions", async (req, res) => {
  const body = IngestPdfArgs.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Paramètres d'ingestion invalides." });
    return;
  }
  try {
    const result = z.object(IngestPdfOutput).parse(await callTool("ingest_pdf", body.data));
    res.json(result);
  } catch (error) {
    respondError(res, error, "ingestion PDF");
  }
});

app.post(
  "/api/ingestions/upload",
  express.raw({ type: "application/pdf", limit: MAX_PDF_UPLOAD_BYTES }),
  async (req, res) => {
    if (!req.is("application/pdf")) {
      res.status(415).json({ error: "Le type MIME doit être application/pdf." });
      return;
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "Le fichier PDF est vide ou invalide." });
      return;
    }
    if (!hasPdfSignature(req.body)) {
      res.status(400).json({ error: "Le contenu envoyé n'est pas un PDF valide." });
      return;
    }

    const metadata = PdfUploadMetadata.safeParse({
      course: req.query.course,
      chapter: req.query.chapter,
      title: req.query.title,
      filename: req.query.filename,
    });
    if (!metadata.success) {
      res.status(400).json({ error: "Nom de fichier ou métadonnées d'indexation invalides." });
      return;
    }

    let target: ReturnType<typeof createPdfUploadTarget> | undefined;
    let savedPath: string | null = null;
    let ingestionFinished = false;
    try {
      target = createPdfUploadTarget(config.paths.data, metadata.data.course, metadata.data.filename);
      const dataRoot = await realpath(config.paths.data);
      const courseDirectory = path.dirname(target.absolutePath);
      await mkdir(courseDirectory, { recursive: true });
      const realCourseDirectory = await realpath(courseDirectory);
      const relativeDirectory = path.relative(dataRoot, realCourseDirectory);
      if (
        relativeDirectory === ".."
        || relativeDirectory.startsWith(`..${path.sep}`)
        || path.isAbsolute(relativeDirectory)
      ) {
        throw new ToolInputError("Le dossier de destination sort de data/.");
      }

      const file = await open(target.absolutePath, "wx", 0o600);
      try {
        await file.writeFile(req.body);
        savedPath = target.absolutePath;
      } catch (error) {
        await file.close();
        await unlink(target.absolutePath).catch(() => {});
        throw error;
      }
      await file.close();

      const result = z.object(IngestPdfOutput).parse(await callTool("ingest_pdf", {
        path: target.relativePath,
        course: metadata.data.course,
        chapter: metadata.data.chapter,
        title: metadata.data.title,
      }));
      ingestionFinished = true;
      if (result.status === "unchanged") {
        await unlink(target.absolutePath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") console.error("suppression du doublon PDF :", error.message);
        });
      }
      res.status(201).json({
        ...result,
        file: { name: metadata.data.filename, path: target.relativePath },
      });
    } catch (error) {
      if (savedPath && !ingestionFinished) {
        await unlink(savedPath).catch((cleanupError: NodeJS.ErrnoException) => {
          if (cleanupError.code !== "ENOENT") console.error("nettoyage du PDF après échec :", cleanupError.message);
        });
      }
      respondError(res, error, "upload PDF");
    }
  },
);

const QuizBody = z.object({
  course: z.string().regex(/^[a-z0-9_]+$/),
  chapter: z.string().regex(/^chap\d{2,3}$/),
  n_questions: z.number().int().min(3).max(15).default(5),
  settings: ChatSettingsPatchSchema.optional(),
}).strict();

app.post("/api/quiz", async (req, res) => {
  const body = QuizBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Paramètres du quiz invalides." });
    return;
  }
  try {
    const settings = resolveChatSettings(body.data.settings, undefined, defaultSettings);
    const material = z.object(GetQuizMaterialOutput).parse(await callTool("get_quiz_material", {
      course: body.data.course,
      chapter: body.data.chapter,
      n_questions: body.data.n_questions,
    }));
    const passages = material.passages.map((passage) =>
      `### ${formatCitation(passage.source)}\n${passage.text}`,
    ).join("\n\n");
    const prompt = `Rédige un QCM de ${material.n_questions} questions sur ${body.data.course} ${body.data.chapter}, en français.

Utilise uniquement les passages ci-dessous. Chaque question a exactement 4 choix et une seule bonne réponse.
L'explication justifie la réponse en une ou deux phrases. La source doit être copiée exactement depuis un passage.
Réponds uniquement en JSON avec la forme :
{"course":"${body.data.course}","chapter":"${body.data.chapter}","questions":[{"id":"q1","question":"...","choices":["...","...","...","..."],"answer_index":0,"explanation":"...","source":{"course":"...","chapter":"...","page":1}}]}

${passages}`;
    const llm = await providerFor(settings.provider);
    const generated = await llm.complete(prompt, settings.model ?? undefined);
    const json = generated.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const quiz = Quiz.parse(JSON.parse(json));
    res.json({
      quiz,
      provider: settings.provider,
      citations: [...new Set(quiz.questions.map((question) => formatCitation(question.source)))],
    });
  } catch (error) {
    respondError(res, error, "génération de quiz");
  }
});

const FeedbackBody = z.object({
  messageId: z.coerce.number().int().positive(),
  vote: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().max(500).optional(),
});

app.post("/api/feedback", async (req, res) => {
  const body = FeedbackBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Retour invalide." });
    return;
  }
  try {
    const result = await pool.query(
      "UPDATE messages SET vote = $1, comment = $2 WHERE id = $3 AND role = 'assistant'",
      [body.data.vote, body.data.comment ?? null, body.data.messageId],
    );
    res.status(result.rowCount ? 200 : 404).json({ ok: Boolean(result.rowCount) });
  } catch (error) {
    respondError(res, error, "retour utilisateur");
  }
});

app.use((
  error: Error & { status?: number; type?: string },
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction,
) => {
  if (error.status === 413 || error.type === "entity.too.large") {
    res.status(413).json({ error: "Le PDF dépasse la limite de 25 Mo." });
    return;
  }
  if (error.status === 400) {
    res.status(400).json({ error: "Requête invalide." });
    return;
  }
  console.error("requête HTTP :", error.message);
  res.status(500).json({ error: "Erreur interne." });
});

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => console.error(`API sur http://localhost:${port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(async () => {
      await mcp.close();
      await pool.end();
      process.exit(0);
    });
  });
}
