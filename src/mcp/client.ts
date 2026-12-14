import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function connectCoursemind(): Promise<Client> {
  // Le serveur hérite de l'environnement (.env déjà chargé par --env-file dans ce processus).
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
  );
  const transport = new StdioClientTransport({
    command: process.execPath,                         // le node courant, pas de "npx" (soucis sous Windows)
    args: ["--import", "tsx", "src/mcp/server.ts"],
    cwd: process.cwd(),
    env,
    stderr: "inherit",                                 // logs du serveur visibles dans ton terminal
  });
  const client = new Client({ name: "coursemind-agent", version: "0.1.0" });
  await client.connect(transport);
  return client;
}