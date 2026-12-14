import { z } from "zod";
import path from "node:path";
import { stat } from "node:fs/promises";
import { config } from "../config.js";
import { ingestFile } from "../rag/ingest/ingest.js"; // ← adapte au dossier réel d'ingest.ts
import { IngestPdfArgs, IngestPdfOutput } from "./schemas.js";
import { ToolInputError } from "./errors.js";

const DATA_DIR = path.resolve(config.paths.data);

export type IngestPdfResult = z.infer<z.ZodObject<typeof IngestPdfOutput>>;

export async function ingestPdf(input: z.input<typeof IngestPdfArgs>): Promise<IngestPdfResult> {
  const args = IngestPdfArgs.parse(input);

  // `path` est relatif à data/ (ex: "reseaux_ip/chap05-routage.pdf") ; tout ce qui sort de data/ est refusé
  const full = path.resolve(DATA_DIR, args.path);
  const rel = path.relative(DATA_DIR, full);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new ToolInputError(`Chemin refusé "${args.path}" : le PDF doit être dans data/.`);
  }
  if (!/\.pdf$/i.test(full)) throw new ToolInputError(`"${args.path}" n'est pas un PDF.`);
  const st = await stat(full).catch(() => null);
  if (!st?.isFile()) throw new ToolInputError(`Fichier introuvable : data/${rel.replaceAll("\\", "/")}`);

  const r = await ingestFile({ course: args.course, filePath: full, chapter: args.chapter, title: args.title });

  return {
    status: r.status,
    chunks: r.chunks,
    pages_kept: r.pages_kept,
    pages_skipped: r.pages_skipped,
    ...(r.reason !== undefined ? { reason: r.reason } : {}),
  };
}