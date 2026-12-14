import { readFile } from "node:fs/promises";
import { pool } from "../../db/pool.js";
import { search, type Mode, type SearchFilters } from "../retrieval/search.js";
import { rerank } from "../retrieval/rerank.js";
type Question = {
  id: string;
  type: string;
  question: string;
  course: string;
  chapter?: string;
  must_contain: string[];
  pages_info?: string;
};


type EvalMode = Mode | "rerank";
const MODES: EvalMode[] = ["vector", "text", "hybrid", "rerank"];
const args = process.argv.slice(2);
const NOFILTER = args.includes("--nofilter");
const CANDIDATES_FOR_RERANK = Number(args.find((a) => a.startsWith("--cand="))?.slice(7) ?? 20);
const K = Number(args.find((a) => a.startsWith("--k="))?.slice(4) ?? 5);
const files = args.filter((a) => !a.startsWith("--"));
if (files.length === 0) files.push("src/rag/eval/questions_sociologie.json");

// minuscules, sans accents, apostrophes droites, espaces réduits
const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();


type Result = { q: Question; rank: number | null; pages: string };

async function runMode(mode: EvalMode, questions: Question[]): Promise<Result[]> {
  const out: Result[] = [];
  let ms = 0; // temps total de recherche pour ce mode

  for (const q of questions) {
    const filters: SearchFilters = NOFILTER
      ? {}
      : { course: q.course, chapter: q.chapter };

    const t0 = performance.now();
    const hits =
      mode === "rerank"
        ? await rerank(
            q.question,
            await search(q.question, filters, CANDIDATES_FOR_RERANK, "hybrid"),
            K
          )
        : await search(q.question, filters, K, mode);
    ms += performance.now() - t0;

    const targets = q.must_contain.map(norm);
    const idx = hits.findIndex((h) => {
      const c = norm(h.content);
      return targets.some((t) => c.includes(t));
    });
    out.push({
      q,
      rank: idx === -1 ? null : idx + 1,
      pages: hits.map((h) => `${h.page}-${h.pageEnd}`).join(" "),
    });
  }

  console.log(` ${(ms / questions.length).toFixed(0)} ms/question`);
  return out;
}

const pct = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(0) + "%" : "-");

function summarize(res: Result[]) {
  const hit = (r: Result, n: number) => r.rank !== null && r.rank <= n;
  return {
    [`recall@1`]: pct(res.filter((r) => hit(r, 1)).length, res.length),
    [`recall@${K}`]: pct(res.filter((r) => hit(r, K)).length, res.length),
    MRR: (res.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / res.length).toFixed(3),
  };
}

async function main() {
  const questions: Question[] = (
    await Promise.all(files.map(async (f) => JSON.parse((await readFile(f, "utf8")).replace(/^\uFEFF/, ""))))
  ).flat();
  console.log(`${questions.length} questions, k=${K}\n`);

  const results = {} as Record<EvalMode, Result[]>;
  for (const mode of MODES) {
    process.stdout.write(`mode ${mode}...`);
    results[mode] = await runMode(mode, questions);
    console.log(" ok");
  }

  console.log("\n=== Global ===");
  console.table(Object.fromEntries(MODES.map((m) => [m, summarize(results[m])])));

  console.log(`\n=== recall@${K} par type de question ===`);
  const types = [...new Set(questions.map((q) => q.type))];
  console.table(
    Object.fromEntries(
      types.map((t) => [
        t,
        Object.fromEntries(
          MODES.map((m) => {
            const sub = results[m].filter((r) => r.q.type === t);
            return [m, `${pct(sub.filter((r) => r.rank !== null).length, sub.length)} (${sub.length})`];
          })
        ),
      ])
    )
  );

  console.log("\n=== Questions ratées en hybrid ===");
  for (const r of results.hybrid.filter((r) => r.rank === null)) {
    const v = results.vector.find((x) => x.q.id === r.q.id)!.rank;
    const t = results.text.find((x) => x.q.id === r.q.id)!.rank;
    console.log(`- ${r.q.id} [${r.q.type}] ${r.q.question}`);
    console.log(`    attendu : ${r.q.must_contain.join(" | ")} (p.${r.q.pages_info ?? "?"})`);
    console.log(`    obtenu  : ${r.pages}   (vector rang ${v ?? "x"}, text rang ${t ?? "x"})`);
  }
console.log("\n=== Mal classées en hybrid (rang > 1) ===");
for (const r of results.hybrid.filter((r) => r.rank !== null && r.rank > 1)) {
console.log(`- ${r.q.id} (bon chunk en rang ${r.rank}) : ${r.q.question}`);
console.log(`    pages obtenues dans l'ordre : ${r.pages} | attendu : p.${r.q.pages_info}`);
}
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });