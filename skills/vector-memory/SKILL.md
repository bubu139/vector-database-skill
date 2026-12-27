---
name: vector-memory
description: >-
  Use this skill when saving, recalling, auditing, or cleaning distilled cross-session workspace memories via the vector-memory MCP server to save tokens and keep project context accurate.
---

# Vector Memory Workflow

Use the `vector-memory` MCP tools to persist distilled project knowledge across sessions without re-reading large portions of the repository.

## When to Recall

1. At the start of a task involving project architecture, conventions, past decisions, or known gotchas, call `memory_recall` with the workspace root path and a short focused query.
2. Check for `[STALE]` flags on recalled items. Whenever an item is marked `[STALE]`, verify the current file on disk before relying on it, then update or forget the stale record.

## When to Remember

Save only durable, high-signal facts — never raw transcripts or secrets:

- `decision`: finalized technical choices and why alternatives were rejected.
- `convention`: naming, layout, API, or workflow rules specific to this repo.
- `architecture`: high-level module boundaries and data flow summaries.
- `gotcha`: non-obvious bugs, platform quirks, or invariants that caused rework.
- `summary`: concise overview of a subsystem or completed milestone.
- `preference`: cross-project user preferences (use `workspace: "global"`).

Keep each `content` short and dense (under 2,000 characters). Pass `source_path` (relative to workspace root) whenever a memory describes a specific file so staleness is detected automatically. When replacing an older memory, pass `supersedes_id`.

## Maintenance

- Call `memory_manage` with `action: "stats"` to inspect recall counts and returned character volume.
- Call `memory_manage` with `action: "list"` to review stored entries for a workspace.
- Call `memory_manage` with `action: "prune_stale"` (or `memory_forget` with `stale_only: true`) to remove outdated entries whose source files changed or were deleted.
- Call `memory_manage` with `action: "export"` to dump active workspace memories as Markdown.
