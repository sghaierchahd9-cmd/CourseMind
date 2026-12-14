
import Groq from "groq-sdk";
import type {
  ChatCompletionMessageParam, ChatCompletionTool, ChatCompletionMessageToolCall,
} from "groq-sdk/resources/chat/completions";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { requireEnv, type Context, type LlmProvider, type Step } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";
import { searchArgumentsWithSettings } from "../agent/chatSettings.js";
type ToolState = { searches: number };

const MAX_ROUNDS = 4;          
const MAX_TOOL_RESULT = 24_000; 

let groq: Groq | null = null;
const client = () => (groq ??= new Groq({ apiKey: requireEnv("GROQ_API_KEY") }));

let toolsCache: ChatCompletionTool[] | null = null;
async function mcpTools(mcp: Client): Promise<ChatCompletionTool[]> {
  if (toolsCache) return toolsCache;
  const { tools } = await mcp.listTools();
  toolsCache = tools
    .filter((t) => t.name !== "ingest_pdf") 
    .map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description ?? "",
        parameters: t.inputSchema as Record<string, unknown>,
      },
    }));
  return toolsCache;
}

export const provider: LlmProvider = {
  name: "groq",

  async answer(ctx: Context, question: string, mcp: Client, settings) {
    const model = settings?.model ?? requireEnv("GROQ_MODEL");
    const tools = await mcpTools(mcp);
    const steps: Step[] = [];

    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: await buildSystemPrompt("groq", mcp, ctx.summary, settings) },
      ...ctx.history.map((m): ChatCompletionMessageParam => ({ role: m.role, content: m.content })),
      { role: "user", content: question },
    ];

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const res = await create(model, messages, tools, "auto");
      const msg = res.choices[0]!.message;

      if (!msg.tool_calls?.length) {
        return { provider: "groq", text: msg.content?.trim() || "(réponse vide)", steps };
      }

      messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });

      for (const call of msg.tool_calls) {
        const { content, step } = await runTool(mcp, call, { searches: 0 }, settings);
        steps.push(step);
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
    }

    messages.push({
      role: "user",
      content: "Réponds maintenant avec les informations déjà obtenues, sans appeler d'autre outil.",
    });
    const final = await create(model, messages, tools, "none");
    return { provider: "groq", text: final.choices[0]!.message.content?.trim() || "(réponse vide)", steps };
  },

  async complete(prompt: string, model?: string) {
    const res = await client().chat.completions.create({
      model: model ?? requireEnv("GROQ_MODEL"),
      messages: [{ role: "user", content: prompt }],
      temperature: 0.2,
    });
    return res.choices[0]!.message.content?.trim() ?? "";
  },
};

async function create(
  model: string, messages: ChatCompletionMessageParam[], tools: ChatCompletionTool[],
  toolChoice: "auto" | "none",
) {
  const req = { model, messages, tools, tool_choice: toolChoice, temperature: 0.2 } as const;
  try {
    return await client().chat.completions.create(req);
  } catch (e) {
    if (String((e as Error).message).includes("tool_use_failed")) {
      console.error("[groq] appel d'outil mal formé, nouvel essai");
      return await client().chat.completions.create(req);
    }
    throw e;
  }
}


async function runTool(
  mcp: Client,
  call: ChatCompletionMessageToolCall,
  state: ToolState,
  settings?: Parameters<LlmProvider["answer"]>[3],
): Promise<{ content: string; step: Step }> {
  const t0 = performance.now();
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(call.function.arguments || "{}");
  } catch {
    const step = { tool: call.function.name, args: call.function.arguments, ms: 0, isError: true };
    return { content: "Arguments JSON invalides : corrige l'appel.", step };
  }

  if (call.function.name === "search_course") {
    state.searches++;
    if (settings) args = searchArgumentsWithSettings(args, settings);
    else if (state.searches === 1) args = { ...args, precise: false };
  }

  try {
    const res = await mcp.callTool({ name: call.function.name, arguments: args });
    const content = res.structuredContent !== undefined
      ? JSON.stringify(res.structuredContent)
      : (res.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
    const step = {
      tool: call.function.name, args, ms: Math.round(performance.now() - t0), isError: res.isError === true,
    };
    return { content: truncate(content), step };
  } catch (e) {
    const step = { tool: call.function.name, args, ms: Math.round(performance.now() - t0), isError: true };
    return { content: `Erreur lors de l'appel : ${(e as Error).message}`, step };
  }
}

function truncate(s: string): string {
  return s.length <= MAX_TOOL_RESULT ? s : s.slice(0, MAX_TOOL_RESULT) + "\n[…résultat tronqué]";
}