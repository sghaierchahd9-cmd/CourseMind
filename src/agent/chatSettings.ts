import { z } from "zod";
import type { ProviderName } from "../llm/llm.js";

const providerSchema = z.enum(["gemini", "groq"]);
const modelSchema = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9._:/-]+$/);
const courseSchema = z.string().regex(/^[a-z0-9_]+$/);
const chapterSchema = z.string().regex(/^chap\d{2,3}$/);

export const ChatSettingsPatchSchema = z.object({
  provider: providerSchema.optional(),
  model: modelSchema.nullable().optional(),
  course: courseSchema.nullable().optional(),
  chapter: chapterSchema.nullable().optional(),
  topK: z.number().int().min(1).max(10).optional(),
  rerank: z.boolean().optional(),
  mode: z.enum(["direct", "revision", "detailed", "quiz"]).optional(),
  memoryEnabled: z.boolean().optional(),
  summarize: z.boolean().optional(),
}).strict();

export const ChatSettingsSchema = ChatSettingsPatchSchema.extend({
  provider: providerSchema,
  course: courseSchema.nullable(),
  chapter: chapterSchema.nullable(),
  topK: z.number().int().min(1).max(10),
  rerank: z.boolean(),
  mode: z.enum(["direct", "revision", "detailed", "quiz"]),
  memoryEnabled: z.boolean(),
  summarize: z.boolean(),
}).superRefine((settings, context) => {
  if (settings.chapter && !settings.course) {
    context.addIssue({
      code: "custom",
      path: ["chapter"],
      message: "Un chapitre nécessite une matière.",
    });
  }
});

export type ChatSettings = z.infer<typeof ChatSettingsSchema>;
export type ChatSettingsPatch = z.infer<typeof ChatSettingsPatchSchema>;

export function resolveChatSettings(
  patch: ChatSettingsPatch = {},
  current?: ChatSettings,
  defaults?: Partial<ChatSettings>,
): ChatSettings {
  const provider = patch.provider ?? current?.provider ?? defaults?.provider ?? "gemini";
  const model = Object.hasOwn(patch, "model")
    ? patch.model ?? undefined
    : patch.provider && current && patch.provider !== current.provider
      ? undefined
      : current?.model ?? defaults?.model;
  const merged = {
    course: null,
    chapter: null,
    topK: 5,
    rerank: false,
    mode: "direct" as const,
    memoryEnabled: true,
    summarize: true,
    ...defaults,
    ...current,
    ...patch,
  };
  return ChatSettingsSchema.parse({ ...merged, provider, model });
}

export function searchArgumentsWithSettings(
  args: Record<string, unknown>,
  settings: ChatSettings,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...args, k: settings.topK, precise: settings.rerank };
  if (settings.course) {
    result.course = settings.course;
    if (settings.chapter) result.chapter = settings.chapter;
    else delete result.chapter;
  }
  return result;
}

export function defaultProvider(value: string | undefined): ProviderName {
  if (value === undefined || value === "gemini") return "gemini";
  if (value === "groq") return "groq";
  throw new Error(`Provider inconnu "${value}" (attendu : gemini | groq)`);
}
