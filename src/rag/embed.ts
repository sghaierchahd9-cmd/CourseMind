import { pipeline, env, type FeatureExtractionPipeline } from "@huggingface/transformers";
import path from "node:path";
import { config } from "../config.js";

env.allowLocalModels = true;
env.localModelPath = path.resolve("models");
env.allowRemoteModels = false; // plus aucun appel réseau, erreur claire si un fichier manque

const MODEL = config.embedding.model; // 768 dims
let extractor: FeatureExtractionPipeline | null = null;

async function getExtractor() {
  extractor ??= (await pipeline("feature-extraction", MODEL,{dtype: "q8",})) as FeatureExtractionPipeline;
  return extractor;
}

// e5 exige les préfixes "passage: " (chunks) et "query: " (questions)
export async function embed(texts: string[], kind: "passage" | "query"): Promise<number[][]> {
  const ex = await getExtractor();
  const out = await ex(texts.map((t) => `${kind}: ${t}`), { pooling: "mean", normalize: true });
  return out.tolist() as number[][];
}