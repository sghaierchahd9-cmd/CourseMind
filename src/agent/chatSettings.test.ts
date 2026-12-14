import assert from "node:assert/strict";
import test from "node:test";
import {
  ChatSettingsSchema,
  resolveChatSettings,
  searchArgumentsWithSettings,
} from "./chatSettings.js";

test("chat settings reject a chapter without a course", () => {
  assert.throws(() => ChatSettingsSchema.parse({
    provider: "gemini",
    course: null,
    chapter: "chap01",
    topK: 5,
    rerank: false,
    mode: "direct",
    memoryEnabled: true,
    summarize: true,
  }));
});

test("switching provider clears a model selected for the previous provider", () => {
  const current = resolveChatSettings({ provider: "gemini", model: "gemini-2.5-flash" });
  const updated = resolveChatSettings({ provider: "groq" }, current);
  assert.equal(updated.provider, "groq");
  assert.equal(updated.model, undefined);
});

test("clearing a model returns to the provider default", () => {
  const current = resolveChatSettings({ provider: "gemini", model: "gemini-2.5-pro" });
  const updated = resolveChatSettings({ model: null }, current);
  assert.equal(updated.model, undefined);
});

test("a configured course and chapter override the model tool-call filters", () => {
  const settings = resolveChatSettings({ course: "reseaux_ip", chapter: "chap04", topK: 3, rerank: true });
  assert.deepEqual(searchArgumentsWithSettings(
    { query: "routage", course: "sociologie", chapter: "chap01", k: 10, precise: false },
    settings,
  ), {
    query: "routage",
    course: "reseaux_ip",
    chapter: "chap04",
    k: 3,
    precise: true,
  });
});
