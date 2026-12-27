# Vector Memory Architecture

> updated 2026-12-27 · v0.1.0

## Summary

`vector-memory` is a self-contained Antigravity plugin (`plugin.json`) that stores distilled cross-session memories per workspace in a local SQLite database (`${PLUGIN_DATA}/memory.sqlite`) and retrieves them with hybrid semantic + full-text ranking.

## Components

| Module | Single Responsibility |
|---|---|
| `src/types.ts` | Domain types, limits, constants, `Result<T>`, and `Embedder` interface. |
| `src/config.ts` | Shared data directory and ONNX model cache directory resolution across CLI, MCP server, and hook. |
| `src/text.ts` | UTF-8 NFC normalization, codepoint-safe truncation, secret detection, workspace key canonicalization, FTS5 query sanitization, and workspace path containment. |
| `src/embedder.ts` | Local ONNX feature extraction (`@huggingface/transformers`), E5 `passage:` / `query:` prefixing, and L2 normalization. |
| `src/store.ts` | `node:sqlite` (`DatabaseSync`) persistence, WAL mode, schema migration (`PRAGMA user_version`), FTS5 trigger sync, and append-only `memory_events` logging. |
| `src/retrieval.ts` | Exact `Float32Array` dot-product cosine scoring, Reciprocal Rank Fusion (RRF), source file `mtime` staleness verification, and character-budgeted formatting. |
| `src/service.ts` | Boundary orchestration returning `Result<T>` across remember, recall, forget, list, stats, and export. |
| `src/server.ts` | Stdio MCP server exposing 4 minimal-schema tools (`memory_remember`, `memory_recall`, `memory_forget`, `memory_manage`). |
| `src/hook-session-start.ts` | Read-only `SessionStart` hook (<30ms, no ML load) emitting a compact workspace highlight or `{}`. |
| `src/cli.ts` | Terminal wrapper over `MemoryService` for `warmup`, `list`, `recall`, `stats`, `forget`, `prune-stale`, and `export`. |

## Key Design Constraints

- **No `PreInvocation` hook:** Antigravity hooks run synchronously on every model invocation; running embeddings or injecting variable context there degrades latency and invalidates prompt caching.
- **No native C++ addons:** Built-in `node:sqlite` + in-memory `Float32Array` cosine scan avoids `node-gyp` build failures across OSes while keeping latency under ~5ms for thousands of distilled entries per workspace.
- **Staleness over blind trust:** Memories tied to a `source_path` capture `source_mtime_ms` at write time; recall checks live file `mtime` inside workspace bounds and tags modified/deleted sources with `[STALE]`.
- **Secret rejection:** `src/text.ts` blocks common private keys, API tokens, JWTs, and credential assignments before writing to SQLite.
