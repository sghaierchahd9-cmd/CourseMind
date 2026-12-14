import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { ToolInputError } from "../tools/errors.js";
import { IngestPdfArgs } from "../tools/schemas.js";

export const MAX_PDF_UPLOAD_BYTES = 25 * 1024 * 1024;

export const PdfUploadMetadata = IngestPdfArgs.omit({ path: true }).extend({
  filename: z.string().trim().min(1).max(255),
}).strict();

export type PdfUploadTarget = {
  absolutePath: string;
  relativePath: string;
  storedName: string;
};

export function createPdfUploadTarget(
  dataDirectory: string,
  course: string,
  originalName: string,
): PdfUploadTarget {
  if (!/^[a-z0-9_]+$/.test(course)) {
    throw new ToolInputError("Matière invalide pour le dossier de destination.");
  }
  const basename = originalName.split(/[\\/]/).pop()?.trim() ?? "";
  if (!/\.pdf$/i.test(basename)) {
    throw new ToolInputError("Le fichier doit avoir l'extension .pdf.");
  }

  const stem = basename.slice(0, -4)
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  const storedName = `${stem || "cours"}-${randomUUID()}.pdf`;
  const root = path.resolve(dataDirectory);
  const absolutePath = path.resolve(root, course, storedName);
  const relative = path.relative(root, absolutePath);
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ToolInputError("Chemin de destination PDF invalide.");
  }

  return {
    absolutePath,
    relativePath: relative.split(path.sep).join("/"),
    storedName,
  };
}

export function hasPdfSignature(content: Buffer): boolean {
  return content.subarray(0, 1024).includes(Buffer.from("%PDF-"));
}
