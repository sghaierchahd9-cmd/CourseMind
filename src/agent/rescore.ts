// src/agent/rescore.ts
// Rejoue la notation sur un .jsonl existant : zéro appel LLM, zéro quota (sauf avec --judge).
//   tsx src/agent/rescore.ts src/agent/eval-results/groq-full.jsonl
//   tsx --env-file=.env src/agent/rescore.ts src/agent/eval-results/groq-full.jsonl --judge
// Sortie en UTF-8 sous PowerShell :  ... | Out-File -Encoding utf8 rescore.txt
import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadQuestions, score, printSummary, type Score, type Step } from "./scoring.js";
import { JudgeAuthError, checkJudgeEnv, judgeAnswer, judgeFor, loadCache, verdictScore } from "./judge.js";

const file = process.argv[2];
if (!file) {
  console.error("usage : tsx src/agent/rescore.ts <fichier.jsonl> [--judge]");
  process.exit(1);
}
const useJudge = process.argv.includes("--judge");

const questions = new Map((await loadQuestions()).map((q) => [q.id, q]));
const old: Score[] = (await readFile(file, "utf8"))
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Score);

const pairs: { before: Score; after: Score }[] = [];
for (const before of old) {
  const q = questions.get(before.id);
  if (!q) {
    console.warn(`${before.id} : question introuvable dans les fichiers de questions, ignorée`);
    continue;
  }
  const after = score(q, { text: before.answer, steps: before.steps as unknown as Step[] }, before.ms);
  pairs.push({ before, after });
}

// 1) ce qui a changé grâce au nouveau scoring
console.log("\n--- Changements de score ---");
for (const { before, after } of pairs) {
  const dc = after.contains !== before.contains;
  const dr = Math.abs(after.cited_ratio - before.cited_ratio) >= 0.2;
  if (dc || dr) {
    console.log(
      `${after.id.padEnd(8)} contenu ${before.contains} -> ${after.contains}   phrases citées ${before.cited_ratio} -> ${after.cited_ratio}`,
    );
  }
}

// 2) ce qui reste sous 100 % : mots-clés d'abord, puis (option) juge LLM
const answerProvider = path.basename(file).split("-")[0] ?? "groq";
const judge = judgeFor(answerProvider);
if (useJudge) {
  try {
    checkJudgeEnv(judge);
  } catch (e) {
    console.error(`\nJuge ${judge} impossible : ${(e as Error).message}`);
    process.exit(1);
  }
}
let judgeOn = useJudge;
const cache = useJudge ? await loadCache() : {};
const judged: Score[] = [];

console.log(`\n--- Encore < 100 % (mots-clés)${useJudge ? ` -> verdict du juge (${judge})` : ""} ---`);
for (const { after } of pairs) {
  const q = questions.get(after.id)!;
  // les questions hors cours sont toujours relues par le juge : un refus suivi d'une réponse inventée doit se voir
  if (after.contains >= 1 && !(q.expect_refusal && judgeOn)) {
    judged.push(after);
    continue;
  }
  console.log(`\n${after.id} (${(after.contains * 100).toFixed(0)} %)${after.refused_no_search ? "  ⚠ refus sans recherche" : ""}`);
  console.log("  attendu :", q.expect_refusal ? "(refus attendu : question hors cours)" : q.must_contain);
  console.log("  réponse :", after.answer.replace(/\s+/g, " ").slice(0, 220));

  if (!judgeOn) {
    judged.push(after);
    continue;
  }
  if (after.refused_no_search && !q.expect_refusal) {
    console.log("  juge    : incorrect (refus sans recherche, pas d'appel)");
    judged.push({ ...after, contains: 0 });
    continue;
  }
  try {
    const v = await judgeAnswer(q, after.answer, judge, cache);
    console.log(`  juge    : ${v.verdict} — ${v.raison}`);
    judged.push({ ...after, contains: verdictScore(v.verdict) });
  } catch (e) {
    if (e instanceof JudgeAuthError) {
      judgeOn = false; // une seule alerte, puis on continue avec les mots-clés seuls
      console.error(`\n  ⚠ Juge désactivé pour la suite : ${e.message}\n`);
    } else {
      console.warn(`  juge indisponible (${(e as Error).message}), score mots-clés conservé`);
    }
    judged.push(after);
  }
}

printSummary(`rescore (mots-clés) · ${file}`, pairs.map((p) => p.after));
if (judgeOn) printSummary(`rescore (mots-clés + juge ${judge}) · ${file}`, judged);