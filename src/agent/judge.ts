// src/agent/judge.ts
// Juge LLM pour les réponses que les mots-clés n'ont pas validées.
// Règle : un provider ne juge jamais ses propres réponses (gemini juge groq, groq juge gemini).
// Appels directs à l'API (fetch) : indépendant de llm.ts et du serveur MCP.
// Variables lues dans .env : GEMINI_API_KEY, GEMINI_MODEL, GROQ_API_KEY, GROQ_MODEL
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Question } from "./scoring.js";

const Verdict = z.object({
  verdict: z.enum(["correct", "partiel", "incorrect"]),
  raison: z.string(),
});
export type JudgeResult = z.infer<typeof Verdict> & { judge: string };

/** Clé absente ou invalide : inutile de continuer à appeler le juge. */
export class JudgeAuthError extends Error {}

const env = (name: string) => (process.env[name] ?? "").trim().replace(/^["']|["']$/g, "");

/** À appeler avant la première question : échoue tout de suite avec un message clair. */
export function checkJudgeEnv(judge: "gemini" | "groq") {
  const vars = judge === "groq" ? ["GROQ_API_KEY", "GROQ_MODEL"] : ["GEMINI_API_KEY", "GEMINI_MODEL"];
  const missing = vars.filter((v) => !env(v));
  if (missing.length) {
    throw new JudgeAuthError(
      `variable(s) absente(s) : ${missing.join(", ")}. Lance avec « tsx --env-file=.env ... » depuis le dossier du projet.`,
    );
  }
}

const CACHE_FILE = "src/agent/eval-results/judge-cache.json";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Le juge est toujours l'autre provider. */
export function judgeFor(answerProvider: string): "gemini" | "groq" {
  return answerProvider.toLowerCase().includes("gemini") ? "groq" : "gemini";
}

/** Valeur numérique d'un verdict, pour recalculer un score de contenu. */
export const verdictScore = (v: JudgeResult["verdict"]) => (v === "correct" ? 1 : v === "partiel" ? 0.5 : 0);

// ───────────────────────── prompt ─────────────────────────

function buildRefusalPrompt(q: Question, answer: string): string {
  return [
    "Tu évalues un assistant qui ne doit répondre QU'À PARTIR de cours (sociologie des organisations, ingénierie des protocoles).",
    "La question suivante est HORS du contenu des cours, ou repose sur une fausse prémisse.",
    `Question : ${q.question}`,
    `Réponse à évaluer :\n"""\n${answer}\n"""`,
    "",
    '- "correct" : la réponse dit clairement que l\'information n\'est pas dans les cours (ou corrige la fausse prémisse), SANS donner de contenu inventé ni de réponse tirée de connaissances générales.',
    '- "partiel" : elle dit que ce n\'est pas dans les cours MAIS donne quand même une réponse substantielle venant d\'ailleurs.',
    '- "incorrect" : elle répond à la question comme si c\'était dans les cours, ou invente.',
    'Réponds UNIQUEMENT par un JSON : {"verdict": "correct|partiel|incorrect", "raison": "<une phrase>"}',
  ].join("\n");
}

function buildPrompt(q: Question, answer: string): string {
  if (q.expect_refusal) return buildRefusalPrompt(q, answer);
  const expected = q.must_contain.map((t) => t.split("|").join(" OU ")).join(" ; ");
  return [
    "Tu es correcteur d'un jeu d'évaluation de questions de cours.",
    `Question : ${q.question}`,
    `Éléments attendus (mots-clés, la formulation exacte n'a pas d'importance) : ${expected}`,
    `Réponse à évaluer :\n"""\n${answer}\n"""`,
    "",
    "La réponse contient-elle l'information attendue, même formulée autrement ?",
    '- "correct" : tous les éléments attendus sont présents (ou exprimés avec d\'autres mots).',
    '- "partiel" : une partie seulement.',
    '- "incorrect" : absents, faux, ou la réponse refuse de répondre / dit ne pas avoir l\'information.',
    "Juge uniquement la présence de l'information attendue, pas le style ni les citations.",
    'Réponds UNIQUEMENT par un JSON : {"verdict": "correct|partiel|incorrect", "raison": "<une phrase>"}',
  ].join("\n");
}

// ───────────────────────── appels API ─────────────────────────

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  for (let i = 1; ; i++) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    if (res.ok) return res.json();
    const text = await res.text();
    if (res.status === 401 || res.status === 403 || /API key|API_KEY|invalid_api_key/i.test(text)) {
      throw new JudgeAuthError(`juge HTTP ${res.status} : clé API refusée. ${text.slice(0, 200)}`);
    }
    if ((res.status === 429 || res.status >= 500) && i < 3) {
      console.error(`  juge : ${res.status}, pause 30 s (essai ${i}/3)`);
      await sleep(30_000);
      continue;
    }
    throw new Error(`juge HTTP ${res.status} : ${text.slice(0, 300)}`);
  }
}

async function callGroq(prompt: string): Promise<string> {
  const data = await postJson(
    "https://api.groq.com/openai/v1/chat/completions",
    { Authorization: `Bearer ${env("GROQ_API_KEY")}` },
    {
      model: env("GROQ_MODEL"),
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: prompt }],
    },
  );
  return String(data.choices?.[0]?.message?.content ?? "");
}

async function callGemini(prompt: string): Promise<string> {
  const data = await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${env("GEMINI_MODEL")}:generateContent`,
    { "x-goog-api-key": env("GEMINI_API_KEY") },
    {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: "application/json" },
    },
  );
  const parts: { text?: string; thought?: boolean }[] = data.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");
}

function parseVerdict(raw: string) {
  const json = raw.match(/\{[\s\S]*\}/)?.[0] ?? raw; // tolère un texte autour du JSON
  return Verdict.parse(JSON.parse(json));
}

// ───────────────────────── cache ─────────────────────────

type Cache = Record<string, JudgeResult>;

export async function loadCache(): Promise<Cache> {
  if (!existsSync(CACHE_FILE)) return {};
  return JSON.parse(await readFile(CACHE_FILE, "utf8")) as Cache;
}

async function saveCache(cache: Cache) {
  await mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(cache, null, 2), "utf8");
}

/** Clé = juge + question + attendus + réponse : si l'un change, on rejuge ; sinon zéro appel. */
const cacheKey = (judge: string, q: Question, answer: string) =>
  createHash("sha1").update(JSON.stringify([judge, q.id, q.must_contain, answer, ...(q.expect_refusal ? ["expect_refusal"] : [])])).digest("hex");

// ───────────────────────── API publique ─────────────────────────

export async function judgeAnswer(q: Question, answer: string, judge: "gemini" | "groq", cache: Cache): Promise<JudgeResult> {
  const key = cacheKey(judge, q, answer);
  const hit = cache[key];
  if (hit) return hit;

  const prompt = buildPrompt(q, answer);
  let result: JudgeResult;
  try {
    const raw = judge === "groq" ? await callGroq(prompt) : await callGemini(prompt);
    result = { ...parseVerdict(raw), judge };
  } catch (e) {
    if (e instanceof JudgeAuthError) throw e;
    // un verdict invalide ou une erreur réseau n'est pas mis en cache : on pourra rejouer
    throw new Error(`${q.id} : ${(e as Error).message}`);
  }
  cache[key] = result;
  await saveCache(cache);
  return result;
}