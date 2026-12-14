
import { z } from "zod";
import { ingestPdf } from "./ingestPdf.js";
import { IngestPdfOutput } from "./schemas.js";
import { pool } from "../db/pool.js";

const [file, course, chapter, title] = process.argv.slice(2);
if (!file || !course || !chapter || !title) throw new Error("usage : smoke3.ts <chemin sous data/> <course> <chapter> <titre>");

const r = z.object(IngestPdfOutput).parse(await ingestPdf({ path: file, course, chapter, title }));
console.log(r);

for (const bad of ["../.env", "C:/Windows/win.ini", "sociologie/inexistant.pdf"]) {
  try { await ingestPdf({ path: bad, course, chapter, title }); console.log("PAS BLOQUÉ :", bad); }
  catch (e) { console.log("bloqué ->", (e as Error).message); }
}

await pool.end();