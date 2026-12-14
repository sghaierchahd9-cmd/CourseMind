import { z } from "zod";
import { getChapter } from "./getChapter.js";
import { getQuizMaterial } from "./getQuizMaterial.js";
import { GetChapterOutput, GetQuizMaterialOutput } from "./schemas.js";
import { pool } from "../db/pool.js";

const ch = z.object(GetChapterOutput).parse(await getChapter({ course: "sociologie", chapter: "chap01" }));
console.log(ch.title, `${ch.pages} p.`, `${ch.sections.length} sections`,
  `${ch.sections.reduce((n, s) => n + s.text.length, 0)} car.`, "truncated:", ch.truncated);
console.log("début p.", ch.sections[0]?.page, "→", ch.sections[0]?.text.slice(0, 120), "…");

const part = await getChapter({ course: "sociologie", chapter: "chap01", from_page: 10, to_page: 12 });
console.log("pages 10-12 →", part.sections.map((s) =>
  s.page_end !== undefined ? `${s.page}-${s.page_end}` : `${s.page}`));
const quiz = z.object(GetQuizMaterialOutput).parse(
  await getQuizMaterial({ course: "reseaux_ip", chapter: "chap04", n_questions: 3 }),
);
console.log("quiz :", quiz.passages.map((p) => `p.${p.source.page}`));

try { await getChapter({ course: "sociologie", chapter: "chap09" }); }
catch (e) { console.log("erreur attendue ->", (e as Error).message); }

await pool.end();