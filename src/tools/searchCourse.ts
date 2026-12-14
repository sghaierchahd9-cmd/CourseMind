// src/tools/searchCourse.ts
import { z } from "zod";
import { search, type Hit } from "../rag/retrieval/search.js";
import { rerank } from "../rag/retrieval/rerank.js";
import { SearchCourseArgs, SearchCourseOutput, formatCitation, type Source } from "./schemas.js";
import { ToolInputError } from "./errors.js";
import { knownCourses } from "./listCourses.js";

const PRECISE_CANDIDATES = 8; // ~0,5 s par candidat sur CPU => ~4 s

export type SearchCourseResult = z.infer<z.ZodObject<typeof SearchCourseOutput>>;

// Accepte l'input "brut" (defaults non appliqués) : utilisable par MCP comme par l'UI web.
export async function searchCourse(
  input: z.input<typeof SearchCourseArgs>,
): Promise<SearchCourseResult> {
  const args = SearchCourseArgs.parse(input);

  if (args.chapter && !args.course) {
    throw new ToolInputError("Le filtre `chapter` nécessite aussi `course`.");
  }
  if (args.course) {
    const courses = await knownCourses();
    if (!courses.includes(args.course)) {
      throw new ToolInputError(
        `Matière inconnue "${args.course}". Matières valides : ${courses.join(", ")}.`,
      );
    }
  }

  const t0 = performance.now();
  const filters = { course: args.course, chapter: args.chapter };

  let hits: Hit[];
  if (args.precise) {
    const candidates = await search(
      args.query, filters, Math.max(PRECISE_CANDIDATES, args.k), "hybrid",
    );
    hits = await rerank(args.query, candidates, args.k);
  } else {
    hits = await search(args.query, filters, args.k, "hybrid");
  }

  const results = hits.flatMap((h) => {
    const source = toSource(h);
    if (!source) {
      console.error(`[searchCourse] chunk ${h.id} sans chapitre/page, ignoré`); // stderr !
      return [];
    }
    return [{ text: h.content, score: round4(h.score), source, citation: formatCitation(source) }];
  });

  return {
    results,
    mode: args.precise ? "rerank" : "hybrid",
    took_ms: Math.round(performance.now() - t0),
  };
}

function toSource(h: Hit): Source | null {
  if (h.chapter === null || h.page === null) return null;
  return {
    course: h.course,
    chapter: h.chapter,
    page: h.page,
    // exactOptionalPropertyTypes : on n'écrit jamais page_end: undefined
    ...(h.pageEnd !== null && h.pageEnd !== h.page ? { page_end: h.pageEnd } : {}),
  };
}

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;