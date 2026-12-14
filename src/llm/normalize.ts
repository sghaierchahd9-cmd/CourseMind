export function normalizeAnswer(text: string): string {
  return text
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/\s*【/g, " [")
    .replace(/】/g, "]")
    .replace(/\[([^\]]*)\]/g, (_, inner: string) =>          
      `[${inner
        .replace(/[\u00A0\u202F]/g, " ")                     
        .replace(/[\u2010-\u2015\u2212]/g, "-")              
        .replace(/\s+/g, " ").trim()}]`);
        
}