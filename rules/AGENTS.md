# Vector Memory Rules

- Before scanning multiple files for prior project decisions, conventions, module summaries, or recurring gotchas, call `memory_recall` with the current workspace path.
- Treat any recall entry flagged `[STALE]` as unverified until you re-read the referenced source file.
- After completing a durable architectural decision, convention change, or non-obvious bug root cause, save a concise distilled note with `memory_remember` (attach `source_path` when tied to a specific file).
- Never store raw chat transcripts, large code dumps, or secrets/credentials in vector memory.
