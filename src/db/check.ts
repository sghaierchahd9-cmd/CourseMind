import { pool } from "./pool.js";

const r = await pool.query("SELECT extname FROM pg_extension WHERE extname = 'vector'");
console.log(r.rows.length ? " pgvector actif" : " extension manquante");
await pool.end();