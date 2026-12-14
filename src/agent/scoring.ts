// src/agent/scoring.ts
// Notation pure : aucune connexion, aucun appel LLM. Réutilisable par eval.ts (run) et rescore.ts (rejeu).
import { readFile } from "node:fs/promises";

export type Question = {
  id: string;
  question: string;
  course: string;
  chapter?: string;
  page?: number;
  must_contain: string[];
  type?: string;
  /** Question hors cours : la bonne réponse est de chercher, ne rien trouver, et le dire (ou corriger une fausse prémisse). */
  expect_refusal?: boolean;
};
export type Step = { tool: string; args?: unknown; isError?: boolean };
export type Answer = { text: string; steps: Step[] };

export const QUESTION_FILES = [
  "src/rag/eval/questions_sociologie.json",
  "src/rag/eval/questions_reseaux_ip.json",
  "src/rag/eval/questions_hors_corpus.json",
];

export async function loadQuestions(): Promise<Question[]> {
  const lists = await Promise.all(
    QUESTION_FILES.map(async (f) => JSON.parse(await readFile(f, "utf8")) as Question[]),
  );
  return lists.flat();
}

// ───────────────────────── normalisation du texte ─────────────────────────

/** Enlève le bruit de mise en forme : gras, code, LaTeX, typographie Unicode. */
function clean(s: string): string {
  return s
    .replace(/[\u200B-\u200D\uFEFF]/g, "") // espaces de largeur nulle (gpt-oss)
    .replace(/[\u00A0\u202F]/g, " ") // espaces insécables
    .replace(/[\u2010-\u2015]/g, "-") // tirets typographiques (aller‑retour, Go‑Back‑N)
    .replace(/[’‘]/g, "'")
    .replace(/【/g, "[").replace(/】/g, "]") // crochets pleine largeur
    .replace(/\\text\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:left|right|,|;|!)/g, "")
    .replace(/\\(?:cdot|times)/g, "*")
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1/($2)")
    .replace(/\\[()[\]]/g, "") // \( \) \[ \]
    .replace(/[*`$]/g, ""); // gras, code, délimiteurs LaTeX $...$
}

/** clean + sans accents + minuscules + espaces réduits. */
export function norm(s: string): string {
  return clean(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Version « compacte » : sans espaces, parenthèses ni opérateurs de multiplication. "tx / (tx + 2·tp)" ≈ "tx/(tx+2tp)". */
function compact(s: string): string {
  return s.replace(/[\s()[\]{}*·×_^]/g, "");
}

// ───────────────────────── citations ─────────────────────────

const CITE_SRC = String.raw`\[[a-z0-9_]+ chap\d{2,3} p\.\d+(?:-\d+)?\]`;
const CITE_RE = new RegExp(CITE_SRC);
const CITE_PARSE = /\[([a-z0-9_]+) (chap\d{2,3}) p\.(\d+)(?:-(\d+))?\]/g;

const prep = (s: string) => s.replace(/【/g, "[").replace(/】/g, "]").replace(/[\u200B-\u200D\uFEFF]/g, "");

/** Toutes les citations [matière chapNN p.X(-Y)] ; fonctionne aussi pour [source : [x]] (on lit le crochet interne). */
export function citations(text: string) {
  return [...prep(text).matchAll(CITE_PARSE)].map((m) => ({
    course: m[1]!,
    chapter: m[2]!,
    page: Number(m[3]),
    pageEnd: Number(m[4] ?? m[3]),
  }));
}

/**
 * Part de phrases (>= 40 car.) qui portent une citation.
 * Avant le découpage on rattache la citation à la phrase qu'elle suit :
 *   - "... claire. [cite]"        -> "... claire [cite]."
 *   - citation seule sur sa ligne -> collée à la ligne précédente
 */
export function citedRatio(text: string): number {
  const t = prep(text)
    .replace(/\s*\n\s*(?=\[[a-z0-9_]+ chap)/g, " ")
    .replace(
      new RegExp(`([.!?:])\\s+((?:${CITE_SRC}[\\s;,]*)+)`, "g"),
      (_m, punct: string, cites: string) => ` ${cites.trim()}${punct}`,
    );

  const sentences = t
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.replace(new RegExp(CITE_SRC, "g"), "").replace(/[|*#>-]/g, " ").trim().length >= 40);

  if (sentences.length === 0) return 0;
  return sentences.filter((s) => CITE_RE.test(s)).length / sentences.length;
}

/**
 * Part de BLOCS (un bullet, une ligne de tableau, un paragraphe) qui portent au moins une citation.
 * Plus juste que citedRatio pour les réponses qui citent une fois en fin de paragraphe.
 */
export function citedBlocks(text: string): number {
  const blocks = prep(text)
    .replace(/\s*\n\s*(?=\[[a-z0-9_]+ chap)/g, " ") // citation seule sur sa ligne -> collée au bloc précédent
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.replace(new RegExp(CITE_SRC, "g"), "").replace(/[|*#>-]/g, " ").trim().length >= 40);

  if (blocks.length === 0) return 0;
  return blocks.filter((b) => CITE_RE.test(b)).length / blocks.length;
}

// ───────────────────────── score d'une réponse ─────────────────────────

const REFUSAL =
  /ne dispose pas|ne contiennent pas|ne contient pas|ne traitent pas|ne figure pas|ne figurent pas|n'est pas (?:abordee?|couverte?|traitee?|present)|pas dans les cours|je ne peux pas fournir|pas d'information|aucune information|je suis desole/;

/** Un terme attendu peut proposer des alternatives avec "|" : "autonome|autonomie" -> l'une des deux suffit. */
function hasTerm(text: string, textCompact: string, term: string): boolean {
  return term.split("|").some((alt) => {
    const n = norm(alt);
    return n.length > 0 && (text.includes(n) || textCompact.includes(compact(n)));
  });
}

export function score(q: Question, a: Answer, ms: number) {
  const text = norm(a.text);
  const textCompact = compact(text);
  const found = q.must_contain.filter((m) => hasTerm(text, textCompact, m));

  const cites = citations(a.text);
  const searches = a.steps.filter((s) => s.tool === "search_course");
  const searched = a.steps.some((s) => s.tool === "search_course" || s.tool === "get_chapter");
  const refused = REFUSAL.test(text);

  return {
    id: q.id,
    course: q.course,
    type: q.type ?? null,
    // hors cours : 1 = a cherché puis refusé ; 0,5 = a refusé sans chercher ; 0 = a répondu quand même (risque d'invention)
    contains: q.expect_refusal
      ? refused ? (searched ? 1 : 0.5) : 0
      : q.must_contain.length ? found.length / q.must_contain.length : 1,
    cites_course: cites.some((c) => c.course === q.course),
    cites_page:
      q.page === undefined
        ? null
        : cites.some((c) => c.course === q.course && c.page <= q.page! && q.page! <= c.pageEnd),
    cited_ratio: Math.round(citedRatio(a.text) * 100) / 100,
    cited_blocks: Math.round(citedBlocks(a.text) * 100) / 100,
    used_filter: searches.some((s) => (s.args as { course?: string })?.course === q.course),
    used_precise: searches.some((s) => (s.args as { precise?: boolean })?.precise === true),
    refused,
    refused_no_search: refused && !searched,
    tool_calls: a.steps.length,
    tool_errors: a.steps.filter((s) => s.isError).length,
    ms,
    answer: a.text,
    steps: a.steps,
  };
}
export type Score = ReturnType<typeof score>;

// ───────────────────────── tableau récapitulatif ─────────────────────────

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (x: number) => `${(x * 100).toFixed(0)} %`;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? NaN;
};

function row(label: string, rs: Score[]) {
  const withPage = rs.filter((r) => r.cites_page !== null);
  return {
    groupe: label,
    n: rs.length,
    contenu: pct(avg(rs.map((r) => r.contains))),
    "cite la matière": pct(avg(rs.map((r) => (r.cites_course ? 1 : 0)))),
    "cite la page": withPage.length ? pct(avg(withPage.map((r) => (r.cites_page ? 1 : 0)))) : "—",
    "phrases citées": pct(avg(rs.map((r) => r.cited_ratio))),
    "blocs cités": pct(avg(rs.map((r) => r.cited_blocks ?? NaN))),
    "filtre course": pct(avg(rs.map((r) => (r.used_filter ? 1 : 0)))),
    "precise utilisé": pct(avg(rs.map((r) => (r.used_precise ? 1 : 0)))),
    "refus sans recherche": rs.filter((r) => r.refused_no_search).length,
    "erreurs outils": rs.reduce((n, r) => n + r.tool_errors, 0),
    "outils/question": avg(rs.map((r) => r.tool_calls)).toFixed(1),
    "latence médiane": `${(median(rs.map((r) => r.ms)) / 1000).toFixed(1)} s`,
  };
}

export function printSummary(title: string, results: Score[]) {
  const courses = [...new Set(results.map((r) => r.course))];
  console.log(`\n=== ${title} ===`);
  console.table([row("total", results), ...courses.map((c) => row(c, results.filter((r) => r.course === c)))]);
}