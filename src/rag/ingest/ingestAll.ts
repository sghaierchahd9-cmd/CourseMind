import { readdir } from "node:fs/promises";
import path from "node:path";
import { ingestFile } from "./ingest.js";
import { config } from "../../config.js";
import { pool } from "../../db/pool.js";

const DATA_DIR = path.resolve(config.paths.data);
const ICON = { ingested: "+", unchanged: "=", rejected: "✗" } as const;

async function main() {
  let failed = 0;
  for (const dir of await readdir(DATA_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const files = (await readdir(path.join(DATA_DIR, dir.name))).filter((f) => /\.pdf$/i.test(f)).sort();
    for (const f of files) {
      try {
        const r = await ingestFile({ course: dir.name, filePath: path.join(DATA_DIR, dir.name, f) });
        for (const s of r.pages_skipped) console.warn(`  ! ${f} p.${s.page} ignorée : ${s.reason}`);
        console.log(`${ICON[r.status]} ${dir.name}/${f} → ${r.chapter} « ${r.title} » (${r.chunks} chunks)` +
          (r.reason ? ` : ${r.reason}` : ""));
        if (r.status === "rejected") failed++;
      } catch (e) {
        failed++;
        console.error(`✗ ${dir.name}/${f} : ${(e as Error).message}`); // un fichier raté n'arrête pas les autres
      }
    }
  }
  await pool.end();
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });