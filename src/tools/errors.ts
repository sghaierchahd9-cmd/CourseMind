import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { knownCourses } from "./listCourses.js";

export class ToolInputError extends Error {
  override name = "ToolInputError";
}
export async function chapterNotFound(course: string, chapter: string): Promise<ToolInputError> {
  const courses = await knownCourses();
  if (!courses.includes(course)) {
    return new ToolInputError(`Matière inconnue "${course}". Matières valides : ${courses.join(", ")}.`);
  }
  const { rows } = await pool.query<{ chapter: string }>(
    `SELECT DISTINCT chapter FROM chunks
      WHERE collection = $1 AND course = $2 AND chapter IS NOT NULL
      ORDER BY chapter`,
    [config.collection, course],
  );
  return new ToolInputError(
    `Chapitre "${chapter}" introuvable pour ${course}. Chapitres valides : ${rows.map((r) => r.chapter).join(", ")}.`,
  );
}