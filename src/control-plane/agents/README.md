# Agent definitions (YAML)

One `.yml` file per agent; the file name must equal the agent's `id`. The control plane
validates these (zod schema: `src/control-plane/schema.ts`) before a run is ever created;
the execution plane turns them into LangGraph graphs and enforces the guardrails they declare.

- **After editing a YAML file run `pnpm agents:build`.** It validates every file and writes
  `registry.generated.ts`, which is what the app imports (Workers have no filesystem). A test
  fails if the generated file is out of date.
- A supervisor and each of its subagents are separate files — each becomes its own graph.
  Subagents can't have subagents (graphs stay one level deep) and must belong to a supervisor.
- `audience: organization` supervisors are **sellable**: the platform admin assigns them to an organization
  (a row in `websites`, created as a draft), and they then appear in that organization owner's menu with Run log, Workflow and Data.
- Agents set `menu: business`; their pages hang off the Business menu.
- `organization_config` lists the settings an organization owner may override for their own copy.
- `max_amount` guardrails are in the organization's minor currency units (paise/cents).
- Files starting with `_` and `*.example` files are templates and are never loaded:
  see `_template.yml.example` for the original draft of every field.

Run flow: `docs/agent-platform.md`.
