import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { agentDefinitionSchema, validateRegistry, type AgentDefinition } from "./schema";

/**
 * Node-only: reads and validates src/control-plane/agents/*.yml. Used by the
 * build script and tests. The running app imports registry.generated.ts
 * instead, because Workers have no filesystem.
 */
export const AGENTS_DIR = path.join(process.cwd(), "src", "control-plane", "agents");

export function loadAgentDefinitionsFromDisk(dir = AGENTS_DIR): AgentDefinition[] {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yml") && !f.startsWith("_"))
    .sort();
  const defs: AgentDefinition[] = [];
  const errors: string[] = [];
  for (const f of files) {
    const parsed = agentDefinitionSchema.safeParse(parse(fs.readFileSync(path.join(dir, f), "utf8")));
    if (!parsed.success) {
      for (const i of parsed.error.issues) errors.push(`${f}: ${i.path.join(".") || "(root)"}: ${i.message}`);
      continue;
    }
    if (parsed.data.id !== f.replace(/\.yml$/, ""))
      errors.push(`${f}: id "${parsed.data.id}" must match the file name`);
    defs.push(parsed.data);
  }
  errors.push(...validateRegistry(defs));
  if (errors.length) throw new Error(`Invalid agent definitions:\n  - ${errors.join("\n  - ")}`);
  return defs;
}
