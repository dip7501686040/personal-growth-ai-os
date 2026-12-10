# Agent definitions (YAML)

One `.yml` file per agent. The control plane loads and validates these before a
run is ever created; the execution plane turns them into LangGraph graphs and
enforces the guardrails they declare.

- Files starting with `_` (like `_template.yml`) are templates and are never loaded.
- A supervisor and each of its subagents are separate files — each becomes its own graph.
- Agents in the `business` menu set `menu: business`; their run and workflow pages
  are reached from the Business menu.

See `_template.yml` for every field, and `docs/agent-platform.md` for the run flow.
