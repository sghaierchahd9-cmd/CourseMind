import type { PageText } from "./extractPdf.js";
import { config } from "../../config.js";
export type Chunk = { page: number; pageEnd: number; position: number; content: string };
const MAX_CHARS = config.chunking.maxChars;
const OVERLAP_CHARS = config.chunking.overlapChars;

type Unit = { page: number; text: string };

// Coupe un texte trop long en morceaux <= MAX_CHARS (phrases, puis découpe brute)
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const out: string[] = [];
  let cur = "";
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    // +1 pour l'espace qu'on ajoute entre deux phrases
    if (cur && cur.length + 1 + s.length > MAX_CHARS) {
      out.push(cur);
      cur = "";
    }
    cur += (cur ? " " : "") + s;
  }
  if (cur) out.push(cur);
  return out.flatMap((c) =>
    c.length <= MAX_CHARS ? [c] : c.match(new RegExp(`.{1,${MAX_CHARS}}`, "gs"))!
  );
}

export function chunkPages(pages: PageText[]): Chunk[] {
  // 1. unités = lignes/paragraphes, en gardant la page d'origine
  const units: Unit[] = pages.flatMap((p) =>
    p.text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .flatMap(splitLong)
      .map((text) => ({ page: p.page, text }))
  );

  // 2. accumulation jusqu'à MAX_CHARS, avec chevauchement
  const chunks: Chunk[] = [];
  let buf: Unit[] = [];
  let len = 0;
  let fresh = 0; // unités ajoutées depuis le dernier chunk (hors chevauchement)

  const emit = () => {
  const first = buf[0];
  const last = buf[buf.length - 1];
  if (!first || !last) return;
  chunks.push({
    page: first.page,
    pageEnd: last.page,
    position: chunks.length,
    content: buf.map((u) => u.text).join("\n"),
  });
};

  for (const u of units) {
    if (fresh > 0 && len + u.text.length > MAX_CHARS) {
      emit();
      // garde la fin du chunk comme début du suivant
      const tail: Unit[] = [];
      let l = 0;
      for (let i = buf.length - 1; i >= 0 && l + buf[i].text.length <= OVERLAP_CHARS; i--) {
        tail.unshift(buf[i]);
        l += buf[i].text.length;
      }
      buf = tail;
      len = l;
      fresh = 0;
    }
    buf.push(u);
    len += u.text.length;
    fresh++;
  }
  if (fresh > 0) emit();
  return chunks;
}