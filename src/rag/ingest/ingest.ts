import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { extractPdf, type PageText } from "./extractPdf.js";
import { chunkPages } from "./chunk.js";
import { embed } from "../embed.js";
import { config } from "../../config.js";
import { pool } from "../../db/pool.js";

const COLLECTION = config.collection;
const BATCH = config.embedding.batchSize;
const MIN_GOOD_PAGES = config.quality.minGoodPages;
const PIPELINE_VERSION = 1; // incrémente-le quand tu modifies chunk.ts / cleanBullets / pageQuality

// ---------- nom de fichier -> chapitre ----------

const RE = /^chap(?:itre)?[\s_-]*(\d{1,3})(?:[\s_-]+(.*))?$/i;

export function parseChapterFile(stem: string): { chapter: string; title: string } {
  const m = RE.exec(stem);
  if (!m) throw new Error(`Nom de fichier invalide "${stem}" : attendu chapNN-titre (ex: chap04-routage)`);
  const n = Number(m[1]);
  const title = (m[2] ?? "").replace(/[_-]+/g, " ").trim();
  return { chapter: `chap${String(n).padStart(2, "0")}`, title: title || `Chapitre ${n}` };
}

// controle sur la qualité de texte 

const STOP = new Set(
  ("le la les de des du et en un une est que qui pour dans sur au aux par ce cette ou ne pas plus se sont " +
    "the of and is to in for are with").split(" "),
);

function pageQuality(text: string): { ok: true } | { ok: false; reason: string } {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < config.quality.minWords) return { ok: false, reason: "trop peu de mots" };
  const junk = (text.match(/[\uFFFD\uE000-\uF8FF\u0000-\u0008]/g) ?? []).length;
  if (junk / text.length > 0.02) return { ok: false, reason: "caractères parasites" };
  const stopRatio = words.filter((w) => STOP.has(w)).length / words.length;
  if (stopRatio < config.quality.minStopRatio) return { ok: false, reason: `peu de mots courants (${stopRatio.toFixed(2)})` };
  const avg = words.reduce((s, w) => s + w.length, 0) / words.length;
  if (avg < config.quality.avgWordLen[0] || avg > config.quality.avgWordLen[1]) return { ok: false, reason: "longueur de mots anormale" };
  return { ok: true };
}

function cleanBullets(s: string): string {
  return s
    .replace(/^[ \t]*[©®•●▪■◦·►]\s*/gmu, "- ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

const sha256 = (buf: Buffer) =>
  createHash("sha256")
    .update(buf)
    .update(JSON.stringify({
      v: PIPELINE_VERSION,
      chunking: config.chunking,
      model: config.embedding.model,
      quality: config.quality,
    }))
    .digest("hex");

// ---------- API ----------

export type IngestOptions = {
  course: string;
  filePath: string; 
  chapter?: string; 
  title?: string;
};

export type IngestResult = {
  status: "ingested" | "unchanged" | "rejected";
  course: string;
  chapter: string;
  title: string;
  chunks: number;
  pages_kept: number;
  pages_skipped: { page: number; reason: string }[];
  reason?: string;
};

export async function ingestFile(opts: IngestOptions): Promise<IngestResult> {
  const { course, filePath } = opts;
  const filename = path.basename(filePath);
  const { chapter, title } =
    opts.chapter !== undefined && opts.title !== undefined
      ? { chapter: opts.chapter, title: opts.title }
      : parseChapterFile(filename.replace(/\.pdf$/i, ""));
  const base = { course, chapter, title };

  const hash = sha256(await readFile(filePath));

 
  const { rows } = await pool.query<{ id: number; file_hash: string; title: string }>(
    "SELECT id, file_hash, title FROM documents WHERE collection=$1 AND course=$2 AND chapter=$3",
    [COLLECTION, course, chapter],
  );
  const existing = rows[0];

  if (existing?.file_hash === hash) {
    if (existing.title !== title) {
      await pool.query("UPDATE documents SET title=$1 WHERE id=$2", [title, existing.id]);
    }
    const s = await pool.query<{ chunks: number; pages: number }>(
      "SELECT COUNT(*)::int AS chunks, COUNT(DISTINCT page)::int AS pages FROM chunks WHERE document_id=$1",
      [existing.id],
    );
    return { ...base, status: "unchanged", chunks: s.rows[0]!.chunks, pages_kept: s.rows[0]!.pages, pages_skipped: [] };
  }

  // extraction + contrôle qualité
  const raw = await extractPdf(filePath);
  const good: PageText[] = [];
  const pages_skipped: IngestResult["pages_skipped"] = [];
  for (const p of raw) {
    const q = pageQuality(p.text);
    if (q.ok) good.push({ page: p.page, text: cleanBullets(p.text) });
    else pages_skipped.push({ page: p.page, reason: q.reason });
  }
  if (raw.length === 0 || good.length / raw.length < MIN_GOOD_PAGES) {
    return {
      ...base, status: "rejected", chunks: 0, pages_kept: good.length, pages_skipped,
      reason: `texte illisible (${good.length}/${raw.length} pages OK), OCR nécessaire`,
    };
  }

  const chunks = chunkPages(good);
  if (chunks.length === 0) {
    return { ...base, status: "rejected", chunks: 0, pages_kept: good.length, pages_skipped, reason: "aucun chunk produit" };
  }

  // embeddings avant la transaction
  const vectors: number[][] = [];
  for (let i = 0; i < chunks.length; i += BATCH) {
    vectors.push(...(await embed(chunks.slice(i, i + BATCH).map((c) => c.content), "passage")));
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (existing) await client.query("DELETE FROM documents WHERE id=$1", [existing.id]); // cascade sur chunks
    const doc = await client.query<{ id: number }>(
      `INSERT INTO documents (title, course, chapter, filename, collection, file_hash)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [title, course, chapter, filename, COLLECTION, hash],
    );
    await client.query(
      `INSERT INTO chunks (document_id, collection, course, chapter, page, page_end, position, content, embedding)
       SELECT $1, $2, $3, $4, p, pe, pos, c, e::vector
       FROM unnest($5::int[], $6::int[], $7::int[], $8::text[], $9::text[]) AS t(p, pe, pos, c, e)`,
      [
        doc.rows[0]!.id, COLLECTION, course, chapter,
        chunks.map((c) => c.page),
        chunks.map((c) => c.pageEnd),
        chunks.map((c) => c.position),
        chunks.map((c) => c.content),
        vectors.map((v) => `[${v.join(",")}]`),
      ],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }

  return { ...base, status: "ingested", chunks: chunks.length, pages_kept: good.length, pages_skipped };
}