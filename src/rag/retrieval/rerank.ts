import { AutoTokenizer, AutoModelForSequenceClassification, env } from "@huggingface/transformers";
import path from "node:path";
import type { Hit } from "./search.js";

env.allowLocalModels = true;
env.localModelPath = path.resolve("models");
env.allowRemoteModels = false;

const MODEL = "onnx-community/bge-reranker-v2-m3-ONNX";
const BATCH = 8;

let loaded: Promise<{ tokenizer: any; model: any }> | null = null;
function load() {
  loaded ??= (async () => ({
    tokenizer: await AutoTokenizer.from_pretrained(MODEL),
    model: await AutoModelForSequenceClassification.from_pretrained(MODEL, { dtype: "int8" }),
  }))();
  return loaded;
}

export async function rerank(query: string, hits: Hit[], k = 5): Promise<Hit[]> {
  if (hits.length <= 1) return hits.slice(0, k);
  const { tokenizer, model } = await load();

  const scores: number[] = [];
  for (let i = 0; i < hits.length; i += BATCH) {
    const batch = hits.slice(i, i + BATCH);
    const inputs = tokenizer(batch.map(() => query), {
      text_pair: batch.map((h) => h.content),
      padding: true,
      truncation: true,
      max_length: 512,
    });
    const { logits } = await model(inputs);
    scores.push(...(Array.from(logits.data) as number[]));
  }

  return hits
    .map((h, i) => ({ h, s: scores[i] }))
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map(({ h, s }) => ({ ...h, score: s }));
}