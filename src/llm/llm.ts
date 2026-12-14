import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { normalizeAnswer } from "./normalize.js";
import type { ChatSettings } from "../agent/chatSettings.js";

export type ProviderName = "gemini" | "groq";

export type Step = { tool: string; args: unknown; ms: number; isError: boolean };

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type Context = { summary: string | null; history: ChatMessage[] };

export type AgentAnswer = { provider: ProviderName; text: string; steps: Step[] };

export interface LlmProvider {
  name: ProviderName;
  answer(ctx: Context, question: string, mcp: Client, settings?: ChatSettings): Promise<AgentAnswer>;
  complete(prompt: string, model?: string): Promise<string>;
}

async function loadProvider(name: ProviderName): Promise<LlmProvider> {
  switch (name) {
    case "gemini": return (await import("./gemini.js")).provider;
    case "groq":   return (await import("./groq.js")).provider;
  }
}

export async function getProvider(
  name = process.env.LLM_PROVIDER ?? "gemini",
): Promise<LlmProvider> {
  if (name !== "gemini" && name !== "groq") {
    throw new Error(`Provider inconnu "${name}" (attendu : gemini | groq)`);
  }
  const p = await loadProvider(name);
  return {
    ...p,
    async answer(ctx, question, mcp, settings) {
      const a = await p.answer(ctx, question, mcp, settings);
      return { ...a, text: normalizeAnswer(a.text) };
    },
  };
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variable ${name} manquante dans .env`);
  return v;
}