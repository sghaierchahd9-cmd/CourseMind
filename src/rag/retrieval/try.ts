import { search } from "./search.js";
import {pool} from "../../db/pool.js";

const [query, course, chapter] = process.argv.slice(2);
if (!query) { console.error('Usage : npm run search -- "ma question" [course] [chapter]'); process.exit(1); }

const hits = await search(query, { course, chapter }, 5);
for (const h of hits) {
  console.log(`\n[${h.course} ${h.chapter} p.${h.page}-${h.pageEnd}] score=${h.score.toFixed(4)} ranks=${JSON.stringify(h.ranks)}`);
  console.log(h.content.slice(0, 200).replace(/\n/g, " ") + "...");
}
await pool.end();