import path from "node:path";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variable d'environnement manquante : ${name} (voir .env)`);
  return v;
}

export const config = {
  db: {
    url: process.env["DATABASE_URL"] ?? "postgres://rag:rag@localhost:5433/coursemind",
  },
  paths: {
    data: path.resolve("data"),
  },
  collection: "default",

  embedding: {
    model: "Xenova/multilingual-e5-base",
    dim: 768,          // doit correspondre à vector(768) dans schema.sql
    batchSize: 16,
  },

  chunking: {
    maxChars: 900,    // e5 est limité à 512 tokens
    overlapChars: 150,
  },

  quality: {
    minGoodPages: 0.6, // part minimale de pages lisibles pour accepter un PDF
    minWords: 8,
    maxJunkRatio: 0.02,
    minStopRatio: 0.08,
    avgWordLen: [2.5, 12] as const,
  },
  llm: {
  provider: (process.env.LLM_PROVIDER ?? "gemini") as "gemini" | "groq",
  gemini: { apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL },
  groq: { apiKey: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL },
},
} as const;
