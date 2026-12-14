
import { connectCoursemind } from "../mcp/client.js";
import { getProvider } from "../llm/llm.js";
import { createConversation, loadContext, maybeSummarize, saveMessage } from "./memory.js";
import { pool } from "../db/pool.js";

const argv = process.argv.slice(2);
const convFlag = argv.indexOf("--conv");
const convArg = convFlag >= 0 ? argv[convFlag + 1] : undefined;
const question = argv.filter((_, i) => convFlag < 0 || (i !== convFlag && i !== convFlag + 1)).join(" ").trim();
if (!question) throw new Error('usage : ask.ts [--conv <id>] "ta question"');

const mcp = await connectCoursemind();
try {
  const llm = await getProvider();
  const conversationId = convArg ?? (await createConversation(question));

  const ctx = await loadContext(conversationId);
  await saveMessage(conversationId, "user", question);

  const t0 = performance.now();
  const { text, steps, provider } = await llm.answer(ctx, question, mcp);
  await saveMessage(conversationId, "assistant", text, steps);

  console.log(`\n=== ${provider} · ${Math.round(performance.now() - t0)} ms · `
    + `${ctx.history.length} messages + ${ctx.summary ? "résumé" : "pas de résumé"} en contexte ===\n`);
  console.log(text);
  console.log("\n--- appels d'outils ---");
  for (const [i, s] of steps.entries()) {
    console.log(`${i + 1}. ${s.isError ? "✗" : "✓"} ${s.tool} ${JSON.stringify(s.args)} (${s.ms} ms)`);
  }

  if (await maybeSummarize(conversationId, llm)) console.log("\n(résumé de conversation mis à jour)");
  console.log(`\nconversation : ${conversationId}`);
} finally {
  await mcp.close();
  await pool.end();
}