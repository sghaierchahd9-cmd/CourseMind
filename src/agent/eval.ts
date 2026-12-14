
import { readFile, mkdir, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { connectCoursemind } from "../mcp/client.js";
import { getProvider } from "../llm/llm.js";
import { pool } from "../db/pool.js";
import { loadQuestions, score, printSummary, type Question, type Score } from "./scoring.js";

type Llm = Awaited<ReturnType<typeof getProvider>>;
type Mcp = Awaited<ReturnType<typeof connectCoursemind>>;

const OUT_DIR = "src/agent/eval-results";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));



type Opts = {
  provider?: string;
  limit: number; 
  delay: number; 
  resume: boolean; 
  ids?: Set<string>; 
};

function parseArgs(): Opts {
  const get = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const provider = get("provider");
  const ids = get("ids");
  return {
    ...(provider ? { provider } : {}),
    limit: Number(get("limit") ?? Infinity),
    delay: Number(get("delay") ?? 2000),
    resume: process.argv.includes("--resume"),
    ...(ids ? { ids: new Set(ids.split(",").map((s) => s.trim())) } : {}),
  };
}

//les resultats

function pickOutFile(provider: string, opts: Opts): string {
  if (opts.resume && !opts.ids) return path.join(OUT_DIR, `${provider}-full.jsonl`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(OUT_DIR, `${provider}-${opts.ids ? "rerun-" : ""}${stamp}.jsonl`);
}

async function loadPrevious(outFile: string, opts: Opts): Promise<Score[]> {
  if (!opts.resume || opts.ids || !existsSync(outFile)) return [];
  const lines = (await readFile(outFile, "utf8")).split("\n").filter(Boolean);
  return lines.map((l) => JSON.parse(l) as Score);
}

function selectQuestions(all: Question[], previous: Score[], opts: Opts): Question[] {
  if (opts.ids) return all.filter((q) => opts.ids!.has(q.id));
  const done = new Set(previous.map((r) => r.id));
  return all.filter((q) => !done.has(q.id)).slice(0, opts.limit);
}

// l'agent

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String((e as Error).message);
      // une requête trop grosse (413) ne passera jamais : inutile d'attendre
      if (/413|too large/i.test(msg)) throw e;
      const rateLimited = /429|rate|quota|RESOURCE_EXHAUSTED/i.test(msg);
      if (!rateLimited || i >= tries) throw e;
      console.error(`  quota atteint, pause 30 s (essai ${i}/${tries})`);
      await sleep(30_000);
    }
  }
}

async function runOne(q: Question, llm: Llm, mcp: Mcp): Promise<Score> {
  const t0 = performance.now();
  const answer = await withRetry(() => llm.answer({ summary: null, history: [] }, q.question, mcp));
  return score(q, answer, Math.round(performance.now() - t0));
}

function logLine(i: number, n: number, s: Score) {
  console.log(
    `${String(i).padStart(2)}/${n} ${s.id.padEnd(8)} ` +
      `contenu ${(s.contains * 100).toFixed(0).padStart(3)}%  cite ${s.cites_course}  ` +
      `phrases citées ${(s.cited_ratio * 100).toFixed(0).padStart(3)}%  ` +
      `${s.tool_calls} outil(s)${s.refused_no_search ? "  ⚠ refus sans recherche" : ""}  ${(s.ms / 1000).toFixed(1)} s`,
  );
}



async function main() {
  const opts = parseArgs();
  if (opts.provider) process.env.LLM_PROVIDER = opts.provider;

  const allQuestions = await loadQuestions();
  const mcp = await connectCoursemind();
  const llm = await getProvider();
  await mkdir(OUT_DIR, { recursive: true });

  const outFile = pickOutFile(llm.name, opts);
  const results = await loadPrevious(outFile, opts);
  const questions = selectQuestions(allQuestions, results, opts);
  console.log(`${results.length} déjà faites, ${questions.length} à lancer (total ${allQuestions.length})`);

  try {
    if (questions.length) await sleep(8000); 
    let fails = 0;
    for (const [i, q] of questions.entries()) {
      try {
        const s = await runOne(q, llm, mcp);
        results.push(s);
        await appendFile(outFile, JSON.stringify(s) + "\n");
        logLine(i + 1, questions.length, s);
        fails = 0;
      } catch (e) {
        console.error(`${q.id} : échec — ${(e as Error).message}`);
        if (++fails >= 3) {
          console.error("3 échecs d'affilée : quota probablement épuisé. Relance avec --resume plus tard.");
          break;
        }
      }
      await sleep(opts.delay);
    }
  } finally {
    await mcp.close();
    await pool.end();
  }

  printSummary(`${llm.name} · ${results.length}/${allQuestions.length} questions · ${outFile}`, results);
}

await main();