// src/tools/listCourses.ts
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import type { ListCoursesResult } from "./schemas.js";

// HYPOTHÈSE : une table `documents(collection, course, chapter, title, ingested_at)`
// remplie par ingest.ts. Adapte le JOIN à db/schema.sql si les noms diffèrent.
export async function listCourses(): Promise<ListCoursesResult> {
  const { rows } = await pool.query<{
    course: string;
    chapter: string;
    title: string;
    pages: number;
    chunks: number;
    created_at: Date;
  }>(
    `SELECT c.course, c.chapter, d.title,
            MAX(COALESCE(c.page_end, c.page))::int AS pages,
            COUNT(*)::int                          AS chunks,
            MAX(d.created_at)                     AS created_at
       FROM chunks c
       JOIN documents d
         ON d.collection = c.collection AND d.course = c.course AND d.chapter = c.chapter
      WHERE c.collection = $1 AND c.chapter IS NOT NULL
      GROUP BY c.course, c.chapter, d.title
      ORDER BY c.course, c.chapter`,
    [config.collection],
  );

  const byCourse = new Map<string, ListCoursesResult["courses"][number]>();
  for (const r of rows) {
    const entry = byCourse.get(r.course) ?? { course: r.course, chapters: [] };
    entry.chapters.push({
      chapter: r.chapter,
      title: r.title,
      pages: r.pages,
      chunks: r.chunks,
      created_at: r.created_at.toISOString(),
    });
    byCourse.set(r.course, entry);
  }
  return { courses: [...byCourse.values()] };
}

/** Slugs valides, pour valider l'argument `course` des autres outils. */
export async function knownCourses(): Promise<string[]> {
  const { rows } = await pool.query<{ course: string }>(
    `SELECT DISTINCT course FROM chunks WHERE collection = $1 ORDER BY course`,
    [config.collection],
  );
  return rows.map((r) => r.course);
}