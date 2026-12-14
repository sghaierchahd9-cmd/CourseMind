

import { z } from "zod";


export const Course = z
  .string()
  .regex(/^[a-z0-9_]+$/, "slug en minuscules, ex: reseaux_ip")
  .describe("Slug de la matière, tel que renvoyé par list_courses (ex: sociologie)");

export const Chapter = z
  .string()
  .regex(/^chap\d{2}$/, "format chapNN, ex: chap04")
  .describe("Identifiant du chapitre au format chapNN (ex: chap01)");

const Page = z.number().int().positive();

export const Source = z.object({
  course: Course,
  chapter: Chapter,
  page: Page,
  page_end: Page.optional(),
});
export type Source = z.infer<typeof Source>;

/** reformulation pour la source */
export function formatCitation(s: Source): string {
  const range = s.page_end !== undefined && s.page_end !== s.page ? `-${s.page_end}` : "";
  return `[${s.course} ${s.chapter} p.${s.page}${range}]`;
}


export const ListCoursesInput = {};

const ChapterInfo = z.object({
  chapter: Chapter,
  title: z.string(),
  pages: z.number().int().nonnegative(),
  chunks: z.number().int().nonnegative(),
  created_at: z.string().datetime(),
});

export const ListCoursesOutput = {
  courses: z.array(z.object({ course: Course, chapters: z.array(ChapterInfo) })),
};
export type ListCoursesResult = z.infer<z.ZodObject<typeof ListCoursesOutput>>;

/* pour le search course */
export const SearchCourseInput = {
  query: z.string().min(2).max(500).describe("Question ou mots-clés, en français de préférence"),
  course: Course.optional().describe(
    "Fortement recommandé : filtre sur une matière (appelle list_courses pour les slugs valides)",
  ),
  chapter: Chapter.optional().describe("Filtre sur un chapitre ; nécessite course"),
  k: z.number().int().min(1).max(10).default(5).describe("Nombre de passages renvoyés"),
  precise: z
    .boolean()
    .default(false)
    .describe("true = reranker cross-encoder, plus précis mais ~4 s au lieu de ~50 ms"),
};
export const SearchCourseArgs = z.object(SearchCourseInput);
export type SearchCourseArgs = z.infer<typeof SearchCourseArgs>;

export const SearchCourseOutput = {
  results: z.array(
    z.object({
      text: z.string(),
      score: z.number(),
      source: Source,
      citation: z.string(),
    }),
  ),
  mode: z.enum(["hybrid", "rerank"]),
  took_ms: z.number().int().nonnegative(),
};

// get_chapter 

export const GetChapterInput = {
  course: Course,
  chapter: Chapter,
  from_page: Page.optional().describe("Première page à renvoyer (pagination)"),
  to_page: Page.optional().describe("Dernière page à renvoyer"),
};
export const GetChapterArgs = z.object(GetChapterInput);
export type GetChapterArgs = z.infer<typeof GetChapterArgs>;

export const GetChapterOutput = {
  course: Course,
  chapter: Chapter,
  title: z.string(),
  pages: z.number().int().nonnegative(),
  sections: z.array(z.object({ page: Page,page_end: Page.optional(), text: z.string() })),
  truncated: z.boolean(),
  next_from_page: Page.optional().describe("Si truncated, rappeler avec from_page = cette valeur"),
};

//  get_quiz_material 

export const GetQuizMaterialInput = {
  course: Course,
  chapter: Chapter,
  n_questions: z.number().int().min(3).max(15).default(5),
};
export const GetQuizMaterialArgs = z.object(GetQuizMaterialInput);
export type GetQuizMaterialArgs = z.infer<typeof GetQuizMaterialArgs>;

export const GetQuizMaterialOutput = {
  n_questions: z.number().int(),
  passages: z
    .array(z.object({ text: z.string(), source: Source }))
    .describe("Passages répartis sur tout le chapitre, pas seulement les plus similaires"),
};

//prompt quiz

// Les arguments d'un prompt MCP sont toujours des chaînes.
export const QuizPromptArgs = {
  course: z.string(),
  chapter: z.string(),
  n_questions: z.string().optional(),
};

// Format que le LLM doit produire .
export const QuizQuestion = z.object({
  id: z.string(),
  question: z.string().min(5),
  choices: z.tuple([z.string(), z.string(), z.string(), z.string()]),
  answer_index: z.number().int().min(0).max(3),
  explanation: z.string(),
  source: Source,
});

export const Quiz = z.object({
  course: Course,
  chapter: Chapter,
  questions: z.array(QuizQuestion).min(1),
});
export type Quiz = z.infer<typeof Quiz>;

// ingest_pdf 

export const IngestPdfInput = {
  path: z.string().describe("Chemin du PDF, obligatoirement sous data/"),
  course: Course,
  chapter: Chapter,
  title: z.string().min(1).max(120),
};
export const IngestPdfArgs = z.object(IngestPdfInput);
export type IngestPdfArgs = z.infer<typeof IngestPdfArgs>;

export const IngestPdfOutput = {
  status: z.enum(["ingested", "unchanged", "rejected"]),
  chunks: z.number().int().nonnegative(),
  pages_kept: z.number().int().nonnegative(),
  pages_skipped: z.array(z.object({ page: Page, reason: z.string() })),
  reason: z.string().optional().describe("Pourquoi le PDF a été rejeté (ex: OCR nécessaire)"),
};