
import { readFile, writeFile } from "node:fs/promises";
import { QUESTION_FILES, type Question } from "./scoring.js";

const PATCHES: Record<string, string[]> = {
  "soc-09": ["fonction administrative","management"],
  "soc-13": ["appartenance","attente"],
  "soc-20": ["autonome|autonomie"],
  "res-06": ["constante", "support"],
  "res-07": ["longueur", "debit","trame"],
  "res-10": ["1+2a"],
  "res-12": ["nack", "perdue"],
  "res-14": ["limite gauche"],
  "res-17": ["non","confusion"],
  "res-24": ["ack0", "t3"],
};

const write = process.argv.includes("--write");
const seen = new Set<string>();

for (const file of QUESTION_FILES) {
  const questions = JSON.parse(await readFile(file, "utf8")) as Question[];
  let changed = 0;
  for (const q of questions) {
    const next = PATCHES[q.id];
    if (!next) continue;
    seen.add(q.id);
    console.log(`${q.id.padEnd(7)} ${JSON.stringify(q.must_contain)}  ->  ${JSON.stringify(next)}`);
    q.must_contain = next;
    changed++;
  }
  if (write && changed) await writeFile(file, JSON.stringify(questions, null, 2) + "\n", "utf8");
}

const missing = Object.keys(PATCHES).filter((id) => !seen.has(id));
if (missing.length) console.warn(`\nIds introuvables : ${missing.join(", ")}`);
console.log(write ? "\nFichiers écrits." : "\nDry run : rien n'est écrit. Relance avec --write.");