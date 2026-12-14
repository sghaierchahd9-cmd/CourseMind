import { readFile } from "node:fs/promises";
import { extractText, getDocumentProxy } from "unpdf";
import { config } from "../../config.js";

export type PageText = { page: number; text: string };

export async function extractPdf(path: string=config.paths.data): Promise<PageText[]> {
  const buffer = await readFile(path);
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: false });

  return text
    .map((t, i) => ({ page: i + 1, text: clean(t) }))
    .filter((p) => p.text.length > 20); // ignore les pages vides ou ne contenant qu'une figure
}

function clean(s: string): string {
  return s
    .replace(/-\n(?=\p{L})/gu, "") 
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}