import "./stdoutGuard.js"; // doit rester le premier import
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pool } from "../db/pool.js";
import { embed } from "../rag/embed.js";
import { rerank } from "../rag/retrieval/rerank.js";
import type { Hit } from "../rag/retrieval/search.js";
import {
  ListCoursesInput, ListCoursesOutput,
  SearchCourseInput, SearchCourseOutput,
  GetChapterInput, GetChapterOutput,
  GetQuizMaterialInput, GetQuizMaterialOutput,
  IngestPdfInput, IngestPdfOutput,
  QuizPromptArgs, formatCitation,
} from "../tools/schemas.js";
import { ToolInputError } from "../tools/errors.js";
import { listCourses } from "../tools/listCourses.js";
import { searchCourse } from "../tools/searchCourse.js";
import { getChapter } from "../tools/getChapter.js";
import { getQuizMaterial } from "../tools/getQuizMaterial.js";
import { ingestPdf } from "../tools/ingestPdf.js";

const server = new McpServer({ name: "coursemind", version: "0.1.0" });



type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function run(name: string, fn: () => Promise<Record<string, unknown>>): Promise<ToolResult> {
  try {
    const result = await fn();
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (e) {
    if (e instanceof ToolInputError) {
      // erreur d'argument : message lisible pour que l'agent se corrige
      return { content: [{ type: "text", text: e.message }], isError: true };
    }
    console.error(`[${name}]`, e); // stderr
    return { content: [{ type: "text", text: `Erreur interne dans ${name}.` }], isError: true };
  }
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

//  tools 

server.registerTool(
  "list_courses",
  {
    title: "Lister les matières",
    description:
      "Liste les matières et chapitres disponibles (slugs, titres, nombre de pages). " +
      "À appeler en premier pour connaître les valeurs valides de `course` et `chapter`.",
    inputSchema: ListCoursesInput,
    outputSchema: ListCoursesOutput,
    annotations: READ_ONLY,
  },
  () => run("list_courses", listCourses),
);

server.registerTool(
  "search_course",
  {
    title: "Chercher dans les cours",
    description:
      "Recherche hybride (sémantique + mots-clés) dans les cours. Renvoie des passages avec leur citation " +
      "[matière chapNN p.X] à reprendre telle quelle dans la réponse. Passe TOUJOURS `course` dès que la " +
      "matière est identifiable : la précision est nettement meilleure. precise=true ajoute un reranker " +
      "(~4 s) : à réserver aux questions difficiles ou quand les premiers résultats sont peu pertinents.",
    inputSchema: SearchCourseInput,
    outputSchema: SearchCourseOutput,
    annotations: READ_ONLY,
  },
  (args) => run("search_course", () => searchCourse(args)),
);

server.registerTool(
  "get_chapter",
  {
    title: "Lire un chapitre",
    description:
      "Renvoie le texte d'un chapitre dans l'ordre, découpé en sections avec leurs pages. Utile pour résumer " +
      "ou réviser un chapitre entier. Si truncated=true, rappeler avec from_page = next_from_page.",
    inputSchema: GetChapterInput,
    outputSchema: GetChapterOutput,
    annotations: READ_ONLY,
  },
  (args) => run("get_chapter", () => getChapter(args)),
);

server.registerTool(
  "get_quiz_material",
  {
    title: "Matière pour un quiz",
    description:
      "Renvoie des passages répartis sur tout un chapitre (2 par question) pour rédiger un QCM. " +
      "Chaque question doit reprendre la `source` du passage dont elle est tirée.",
    inputSchema: GetQuizMaterialInput,
    outputSchema: GetQuizMaterialOutput,
    annotations: READ_ONLY,
  },
  (args) => run("get_quiz_material", () => getQuizMaterial(args)),
);

server.registerTool(
  "ingest_pdf",
  {
    title: "Ajouter un PDF de cours",
    description:
      "Ingère un PDF situé dans data/ pour une matière et un chapitre donnés. Si le chapitre existe déjà, " +
      "il est remplacé ; si le fichier est identique, rien n'est recalculé (status=unchanged). " +
      "Un PDF scanné sans texte est rejeté avec la raison.",
    inputSchema: IngestPdfInput,
    outputSchema: IngestPdfOutput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  (args) => run("ingest_pdf", () => ingestPdf(args)),
);

//  prompt "quiz" 

server.registerPrompt(
  "quiz",
  {
    title: "Générer un QCM",
    description: "QCM sur un chapitre, à partir de passages du cours, au format JSON validable.",
    argsSchema: QuizPromptArgs,
  },
  async ({ course, chapter, n_questions }) => {
    const n = Math.min(15, Math.max(3, Number.parseInt(n_questions ?? "5", 10) || 5));
    const material = await getQuizMaterial({ course, chapter, n_questions: n });
    const passages = material.passages
      .map((p, i) => `### Passage ${i + 1} ${formatCitation(p.source)}\nsource: ${JSON.stringify(p.source)}\n${p.text}`)
      .join("\n\n");

    const text = `Rédige un QCM de ${n} questions sur ${course} ${chapter}, en français.

Règles :
- Utilise UNIQUEMENT les passages ci-dessous, aucune connaissance extérieure.
- Une notion différente par question ; 4 choix, une seule bonne réponse, distracteurs plausibles.
- "explanation" justifie la bonne réponse en une ou deux phrases.
- "source" = copie exacte du champ source du passage utilisé.

Réponds UNIQUEMENT avec ce JSON, sans texte autour ni balises \`\`\` :
{"course":"${course}","chapter":"${chapter}","questions":[{"id":"q1","question":"...","choices":["...","...","...","..."],"answer_index":0,"explanation":"...","source":{"course":"...","chapter":"...","page":1}}]}

${passages}`;

    return { messages: [{ role: "user", content: { type: "text", text } }] };
  },
);

// démarrage 

async function warmup() {
  const t0 = performance.now();
  await embed(["warmup"], "query");
  const fake = (id: number): Hit => ({
    id, course: "x", chapter: null, page: null, pageEnd: null, content: "warmup", score: 0, ranks: {},
  });
  await rerank("warmup", [fake(1), fake(2)], 1); // 2 hits : rerank court-circuite en dessous
  console.error(`[coursemind] modèles chargés en ${Math.round(performance.now() - t0)} ms`);
}

async function shutdown() {
  await pool.end().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown); 

await server.connect(new StdioServerTransport());
console.error("[coursemind] serveur MCP prêt (stdio)");
void warmup().catch((e) => console.error("[coursemind] warm-up raté :", e)); // en fond : ne bloque pas le handshake