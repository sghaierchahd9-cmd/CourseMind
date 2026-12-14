
import { pool } from "../../db/pool.js";
import { config } from "../../config.js";
import { embed } from "../embed.js";
export type SearchFilters = { course?: string | undefined; chapter?: string | undefined };
export type Mode = "hybrid" | "vector" | "text";
export type Hit = {
  id: number;
  course: string;
  chapter: string | null;
  page: number | null;
  pageEnd: number | null;
  content: string;
  score: number;
  ranks: { vector?: number; text?: number };
};

const RRF_K = 60;
const CANDIDATES = 30;

function where(f: SearchFilters) {
  const conds = ["collection = $1"];
  const params: unknown[] = [config.collection];
  if (f.course) { params.push(f.course); conds.push(`course = $${params.length}`); }
  if (f.chapter) { params.push(f.chapter); conds.push(`chapter = $${params.length}`); }
  return { sql: conds.join(" AND "), params };
}

export async function search(
  query: string,
  filters: SearchFilters = {},
  k = 5,
  mode: Mode = "hybrid"
): Promise<Hit[]> {
  const w = where(filters);
  let vecRows: any[] = [];
  let textRows: any[] = [];

  if (mode !== "text") {
    const [qvec] = await embed([query], "query");
    const res = await pool.query(
      `SELECT id, course, chapter, page, page_end, content
       FROM chunks WHERE ${w.sql}
       ORDER BY embedding <=> $${w.params.length + 1}::vector
       LIMIT ${CANDIDATES}`,
      [...w.params, `[${qvec.join(",")}]`]
    );
    vecRows = res.rows;
  }

  if (mode !== "vector") {
    try {
      const res = await pool.query(
        `SELECT id, course, chapter, page, page_end, content
         FROM chunks, to_tsquery('french', $${w.params.length + 1}) q
         WHERE ${w.sql} AND tsv @@ q
         ORDER BY ts_rank_cd(tsv, q) DESC
         LIMIT ${CANDIDATES}`,
        [...w.params, toOrQuery(query)]
      );
      textRows = res.rows;
    } catch {
      textRows = []; // requête texte vide ou invalide
    }
  }

  const byId = new Map<number, Hit>();
  const add = (rows: any[], source: "vector" | "text") =>
    rows.forEach((r, i) => {
      const h: Hit = byId.get(r.id) ?? {
        id: r.id, course: r.course, chapter: r.chapter,
        page: r.page, pageEnd: r.page_end, content: r.content,
        score: 0, ranks: {},
      };
      h.score += 1 / (RRF_K + i + 1);
      h.ranks[source] = i + 1;
      byId.set(r.id, h);
    });
  add(vecRows, "vector");
  add(textRows, "text");

  return [...byId.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

function toOrQuery(q: string): string {
  const words = q.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words)].join(" | ") || "''";
}