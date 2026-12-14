import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ProviderName } from "./llm.js";
import type { ChatSettings } from "../agent/chatSettings.js";

const BASE = `Tu es CourseMind, un assistant de révision pour des étudiants de l'INSAT.
Tu réponds UNIQUEMENT à partir des cours accessibles via tes outils, jamais de tes connaissances générales.

Outils :
- search_course : pour toute question de cours. Passe toujours "course" dès que la matière est identifiable
  (la liste des matières est donnée plus bas : inutile d'appeler list_courses pour la retrouver).
  Si les passages trouvés ne répondent pas clairement, relance avec une reformulation ou precise=true.
- get_chapter : pour résumer ou réviser un chapitre entier (si truncated=true, continue avec next_from_page).
- get_quiz_material : pour préparer un QCM sur un chapitre.
- list_courses : seulement si l'étudiant cite une matière absente de la liste ci-dessous.

Règles de réponse :
- Après chaque affirmation tirée d'un passage, ajoute sa citation exactement comme l'outil la renvoie.
- Une seule source par crochet : écris [reseaux_ip chap04 p.4] [reseaux_ip chap04 p.5-6],
  jamais [reseaux_ip chap04 p.4, p.5-6].
- N'invente jamais de numéro de page ni de citation.
- Si les cours ne contiennent pas la réponse, dis-le clairement au lieu de compléter.
- Réponds dans la langue de la question (français par défaut), de façon claire et structurée.`;

const EXTRA: Record<ProviderName, string> = {
  gemini: "",
  groq: `

Pour appeler un outil, utilise exclusivement le mécanisme d'appel d'outils, jamais du JSON dans le texte.
N'appelle pas deux fois le même outil avec les mêmes arguments.`,
};


const CATALOG_TTL_MS = 5 * 60_000; 
let cache: { text: string; at: number } | null = null;

type Courses = { courses: { course: string; chapters: { chapter: string; title: string }[] }[] };

async function catalog(mcp: Client): Promise<string> {
  if (cache && Date.now() - cache.at < CATALOG_TTL_MS) return cache.text;
  try {
    const res = await mcp.callTool({ name: "list_courses", arguments: {} });
    const data = res.structuredContent as Courses | undefined;
    if (!data) throw new Error("pas de structuredContent");
    const text = data.courses
      .map((c) => `- ${c.course} : ${c.chapters.map((ch) => `${ch.chapter} « ${ch.title} »`).join(", ")}`)
      .join("\n");
    cache = { text, at: Date.now() };
    return text;
  } catch (e) {
    console.error("[prompts] catalogue indisponible :", e);
    return "(indisponible : appelle list_courses)";
  }
}

export function invalidateCatalog() {
  cache = null; 
}

export async function buildSystemPrompt(
  provider: ProviderName, mcp: Client, summary: string | null, settings?: ChatSettings,
): Promise<string> {
  const mode = settings?.mode === "revision"
    ? "Mode révision : aide l'étudiante à retrouver et comprendre les notions, avec des étapes courtes et des questions de vérification."
    : settings?.mode === "detailed"
      ? "Mode explication détaillée : structure l'explication en étapes, définis les notions et illustre-les uniquement avec les cours."
      : settings?.mode === "quiz"
        ? "Mode quiz : transforme la notion demandée en questions de révision, sans révéler immédiatement les réponses."
        : "Mode réponse directe : donne d'abord une réponse concise et ciblée.";
  const filters = settings?.course
    ? `\nFiltre de cours imposé : ${settings.course}${settings.chapter ? ` ${settings.chapter}` : ""}.`
    : "";
  const retrieval = settings
    ? `\nRecherche : ${settings.topK} passage(s)${settings.rerank ? ", reranking précis activé" : ""}.`
    : "";
  return BASE
    + `\n\nMatières et chapitres disponibles :\n${await catalog(mcp)}`
    + EXTRA[provider]
    + `\n\n${mode}${filters}${retrieval}`
    + (summary ? `\n\nRésumé des échanges précédents de cette conversation :\n${summary}` : "");
}