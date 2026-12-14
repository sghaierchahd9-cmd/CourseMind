// src/tools/smoke.ts — npx tsx --env-file=.env src/tools/smoke.ts
import { listCourses } from "./listCourses.js";
import { searchCourse } from "./searchCourse.js";
import { pool } from "../db/pool.js";

console.dir(await listCourses(), { depth: 4 });

const fast = await searchCourse({ query: "qu'est-ce que le taylorisme ?", course: "sociologie", k: 3 });
console.log(fast.mode, fast.took_ms + " ms", fast.results.map((r) => r.citation));

const precise = await searchCourse({ query: "fenêtre glissante", course: "reseaux_ip", k: 3, precise: true });
console.log(precise.mode, precise.took_ms + " ms", precise.results.map((r) => r.citation));

try { await searchCourse({ query: "test", course: "maths" }); }
catch (e) { console.log("erreur attendue ->", (e as Error).message); }

await pool.end();