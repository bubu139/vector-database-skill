# Vector Memory — Antigravity Plugin

Antigravity plugin providing **local hybrid vector + FTS5 cross-session memory** so the agent recalls distilled workspace decisions, conventions, module summaries, and gotchas instead of re-reading large portions of your repository.

- **Zero API cost, zero Docker:** uses Node.js built-in `node:sqlite` (WAL + FTS5 with Vietnamese diacritic folding) + local ONNX embeddings (`@huggingface/transformers`, default `Xenova/multilingual-e5-small` for Vietnamese & English).
- **Token-conscious by design:** exposes only 4 concise MCP tools, caps recall output by character budget (`max_chars`), and uses a read-only `SessionStart` hook (<30ms, zero ML load) that injects nothing when a workspace has no stored memories.
- **Anti-staleness & secret safety:** tracks `source_path` file modification times to flag `[STALE]` memories on recall, and rejects common API keys / tokens / private keys before storage.

## Requirements

- **Node.js >= 22.5.0** (for built-in `node:sqlite`).

## Installation

### Option 1: Global Antigravity Plugin (recommended)

Clone directly into Antigravity's global plugins directory, install dependencies, build, and pre-download the local embedding model:

```bash
git clone https://github.com/bubu139/vector-database-skill.git ~/.gemini/config/plugins/vector-memory
cd ~/.gemini/config/plugins/vector-memory
npm install
npm run build
npm run warmup
```

On Windows PowerShell:

```powershell
git clone https://github.com/bubu139/vector-database-skill.git "$env:USERPROFILE\.gemini\config\plugins\vector-memory"
Set-Location "$env:USERPROFILE\.gemini\config\plugins\vector-memory"
npm.cmd install
npm.cmd run build
npm.cmd run warmup
```

Antigravity discovers `~/.gemini/config/plugins/vector-memory/plugin.json` automatically. You can toggle it on/off under **Customizations > Plugins**.

### Option 2: Project-Scoped Plugin

Clone into `.agents/plugins/vector-memory` inside a repository (or reference it from `.agents/plugins.json`), then run `npm install && npm run build`.

## MCP Tools

| Tool | Purpose |
|---|---|
| `memory_remember` | Save or update a distilled memory (`decision`, `convention`, `architecture`, `gotcha`, `summary`, `preference`), with deduplication, secret scanning, and optional `source_path` staleness tracking. |
| `memory_recall` | Hybrid vector cosine + FTS5 BM25 (RRF) search with workspace isolation, `max_chars` budget cap, and `[STALE]` warnings. |
| `memory_forget` | Delete a memory by ID or prune stale entries for a workspace. |
| `memory_manage` | Inspect or maintain memories: `list`, `stats`, `prune_stale`, or `export` to Markdown. |

## CLI Companion

Inspect or clean your memory database directly from the terminal:

```bash
npm run cli -- warmup
npm run cli -- list --workspace /path/to/repo
npm run cli -- recall "auth jwt strategy" --workspace /path/to/repo
npm run cli -- stats --workspace /path/to/repo
npm run cli -- prune-stale --workspace /path/to/repo
npm run cli -- export --workspace /path/to/repo
```

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `VECTOR_MEMORY_MODEL` | `Xenova/multilingual-e5-small` | Local ONNX embedding model ID. |
| `VECTOR_MEMORY_CACHE_DIR` | `~/.cache/antigravity-vector-memory/models` | Shared local cache for ONNX model files (reused by both `npm run warmup` and the MCP server). |
| `VECTOR_MEMORY_DATA_DIR` | `${PLUGIN_DATA}` or `~/.vector-memory-data` | Override directory for `memory.sqlite`. |

## Development

```bash
npm run build
npm test
```

See [docs/arch/vector-memory.md](./docs/arch/vector-memory.md) for schema and retrieval design details.
