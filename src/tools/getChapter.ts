// src/tools/getChapter.ts
import { z } from "zod";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { GetChapterArgs, GetChapterOutput } from "./schemas.js";
import { chapterNotFound } from "./errors.js";

const MAX_CHARS = 40_000; // ~10k tokens : assez pour résumer, sans saturer le contexte

export type GetChapterResult = z.infer<z.ZodObject<typeof GetChapterOutput>>;

type Row = { page: number; page_end: number | null; content: string; title: string };

export async function getChapter(input: z.input<typeof GetChapterArgs>): Promise<GetChapterResult> {
  const args = GetChapterArgs.parse(input);

  // HYPOTHÈSE : chunks.position = ordre du chunk dans le chapitre (celui prévu pour le neighbor expansion).
  const { rows } = await pool.query<Row>(
    `SELECT c.page, c.page_end, c.content, d.title
       FROM chunks c
       JOIN documents d
         ON d.collection = c.collection AND d.course = c.course AND d.chapter = c.chapter
      WHERE c.collection = $1 AND c.course = $2 AND c.chapter = $3
      ORDER BY c.position`,
    [config.collection, args.course, args.chapter],
  );
  if (rows.length === 0) throw await chapterNotFound(args.course, args.chapter);

  const title = rows[0]!.title;
  const pages = Math.max(...rows.map((r) => r.page_end ?? r.page));

  // Filtre de pages : un chunk est gardé s'il chevauche [from, to]
  const from = args.from_page ?? 1;
  const to = args.to_page ?? pages;
  const inRange = rows.filter((r) => (r.page_end ?? r.page) >= from && r.page <= to);

  // Regroupe par page de début, retire le chevauchement entre chunks consécutifs
  const sections: { page: number; page_end?: number; text: string }[] = [];
  let total = 0;
  let prev = "";
  let next_from_page: number | undefined;

  for (const r of inRange) {
    const text = stripOverlap(prev, r.content);
    prev = r.content;
    if (total + text.length > MAX_CHARS && sections.length > 0) {
      next_from_page = r.page;
      break;
    }
    total += text.length;
    const end = r.page_end ?? r.page;
    const last = sections.at(-1);
    if (last && last.page === r.page) {
  last.text += "\n" + text;
  if (end > (last.page_end ?? last.page)) last.page_end = end;
} else {
  sections.push({ page: r.page, ...(end !== r.page ? { page_end: end } : {}), text });
}
  }

  return {
    course: args.course,
    chapter: args.chapter,
    title,
    pages,
    sections,
    truncated: next_from_page !== undefined,
    ...(next_from_page !== undefined ? { next_from_page } : {}),
  };
}

/** Retire le plus long suffixe de `prev` qui est aussi préfixe de `cur` (overlap du chunking). */
function stripOverlap(prev: string, cur: string, maxOverlap = 400, minOverlap = 30): string {
  const max = Math.min(maxOverlap, prev.length, cur.length);
  for (let n = max; n >= minOverlap; n--) {
    if (prev.endsWith(cur.slice(0, n))) return cur.slice(n).trimStart();
  }
  return cur;
}