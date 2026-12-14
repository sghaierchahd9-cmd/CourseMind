// src/tools/getQuizMaterial.ts
import { z } from "zod";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { GetQuizMaterialArgs, GetQuizMaterialOutput, type Source } from "./schemas.js";
import { chapterNotFound } from "./errors.js";

const PASSAGES_PER_QUESTION = 2; // le LLM a du choix sans tout le chapitre
const MIN_CHARS = 200;           // ignore les chunks trop courts (titres, bas de page)

export type GetQuizMaterialResult = z.infer<z.ZodObject<typeof GetQuizMaterialOutput>>;

type Row = { course: string; chapter: string; page: number; page_end: number | null; content: string };

export async function getQuizMaterial(
  input: z.input<typeof GetQuizMaterialArgs>,
): Promise<GetQuizMaterialResult> {
  const args = GetQuizMaterialArgs.parse(input);

  const { rows } = await pool.query<Row>(
    `SELECT course, chapter, page, page_end, content
       FROM chunks
      WHERE collection = $1 AND course = $2 AND chapter = $3
      ORDER BY position`,
    [config.collection, args.course, args.chapter],
  );
  if (rows.length === 0) throw await chapterNotFound(args.course, args.chapter);

  const usable = rows.filter((r) => r.content.length >= MIN_CHARS);
  const pool_ = usable.length > 0 ? usable : rows;
  const picked = spread(pool_, args.n_questions * PASSAGES_PER_QUESTION);

  return {
    n_questions: args.n_questions,
    passages: picked.map((r) => ({ text: r.content, source: toSource(r) })),
  };
}

/** Prend m éléments régulièrement espacés, avec un décalage aléatoire pour varier les quiz. */
function spread<T>(items: T[], m: number): T[] {
  if (items.length <= m) return items;
  const step = items.length / m;
  const offset = Math.random() * step;
  return Array.from({ length: m }, (_, i) => items[Math.floor(offset + i * step)]!);
}

function toSource(r: Row): Source {
  return {
    course: r.course,
    chapter: r.chapter,
    page: r.page,
    ...(r.page_end !== null && r.page_end !== r.page ? { page_end: r.page_end } : {}),
  };
}