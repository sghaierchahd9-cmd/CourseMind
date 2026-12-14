// src/llm/gemini.ts — la boucle de tools est gérée par le SDK (automaticFunctionCalling)
import {
  GoogleGenAI, mcpToTool,
  type CallableTool, type Content, type FunctionCall, type Part,
} from "@google/genai";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { requireEnv, type Context, type LlmProvider, type Step } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";
import { searchArgumentsWithSettings } from "../agent/chatSettings.js";

const MAX_TOOL_CALLS = 6;

let ai: GoogleGenAI | null = null;
const client = () => (ai ??= new GoogleGenAI({ apiKey: requireEnv("GEMINI_API_KEY") }));

export const provider: LlmProvider = {
  name: "gemini",

  async answer(ctx: Context, question: string, mcp: Client, settings) {
    const steps: Step[] = [];
    const tool = traced(await mcpToTool(mcp), steps, settings);

    const contents: Content[] = [
      ...ctx.history.map((m): Content => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
      { role: "user", parts: [{ text: question }] },
    ];

    const res = await client().models.generateContent({
      model: settings?.model ?? requireEnv("GEMINI_MODEL"),
      contents,
      config: {
        systemInstruction: await buildSystemPrompt("gemini", mcp, ctx.summary, settings),
        tools: [tool],
        automaticFunctionCalling: { maximumRemoteCalls: MAX_TOOL_CALLS },
        temperature: 0.2,
      },
    });
    console.error("[gemini] usage :", JSON.stringify(res.usageMetadata));

    // Si la limite d'appels est atteinte, Gemini s'arrête sur un appel d'outil sans texte
    const text = res.text?.trim()
      || (res.functionCalls?.length
        ? `(arrêt : limite de ${MAX_TOOL_CALLS} appels d'outils atteinte)`
        : "(réponse vide)");

    return { provider: "gemini", text, steps };
  },

  async complete(prompt: string, model?: string) {
    const res = await client().models.generateContent({
      model: model ?? requireEnv("GEMINI_MODEL"),
      contents: prompt,
      config: { temperature: 0.2 },
    });
    return res.text?.trim() ?? "";
  },
};

/** Enveloppe le CallableTool de mcpToTool pour tracer chaque appel (sinon la boucle est invisible). */
function traced(
  base: CallableTool,
  steps: Step[],
  settings?: Parameters<LlmProvider["answer"]>[3],
): CallableTool {
  return {
    tool: () => base.tool(),
    async callTool(calls: FunctionCall[]): Promise<Part[]> {
      const out: Part[] = [];
      for (const fc of calls) {
        const t0 = performance.now();
        const args = settings && fc.name === "search_course"
          ? searchArgumentsWithSettings((fc.args ?? {}) as Record<string, unknown>, settings)
          : fc.args;
        const parts = await base.callTool([{ ...fc, ...(args ? { args } : {}) }]);
        const response = JSON.stringify(parts[0]?.functionResponse?.response ?? {});
        steps.push({
          tool: fc.name ?? "?",
          args: args ?? {},
          ms: Math.round(performance.now() - t0),
          isError: response.includes('"isError":true'),
        });
        out.push(...parts);
      }
      return out;
    },
  };
}