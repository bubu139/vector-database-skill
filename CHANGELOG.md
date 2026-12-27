# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-27

### Added

- Antigravity plugin manifest (`plugin.json`), Stdio MCP server config (`mcp_config.json`), lightweight read-only `SessionStart` hook (`hooks.json`), concise always-on rules (`rules/AGENTS.md`), and progressive-disclosure workflow skill (`skills/vector-memory/SKILL.md`).
- Local SQLite (`node:sqlite`, WAL mode) persistence with 1NF tag indexing, FTS5 `unicode61 remove_diacritics 2` full-text search, Float32 vector BLOB storage, and append-only `memory_events` usage tracking.
- Multilingual local ONNX embedder (`@huggingface/transformers`, default `Xenova/multilingual-e5-small` for Vietnamese and English) with automatic E5 `passage:` / `query:` prefixing and L2 normalization.
- Four token-efficient MCP tools (`memory_remember`, `memory_recall`, `memory_forget`, `memory_manage`) plus CLI companion (`warmup`, `remember`, `recall`, `list`, `stats`, `forget`, `prune-stale`, `export`).
- Secret-pattern rejection, workspace path containment checks, content hash and cosine deduplication, character-budgeted recall output, and automatic `[STALE]` flagging when tracked source files change or disappear.
- Automated unit and Stdio MCP/hook integration test suites plus GitHub Actions CI workflow.
