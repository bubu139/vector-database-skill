import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type MemoryCategory,
  type MemoryEventType,
  type MemoryRecord,
  type MemoryStatus,
  type MemorySummary,
} from './types.js';

const CURRENT_SCHEMA_VERSION = 1;

interface MemoryRow {
  id: string;
  workspace_key: string;
  category: MemoryCategory;
  title: string;
  content: string;
  content_hash: string;
  source_path: string | null;
  source_mtime_ms: number | null;
  pinned: number;
  status: MemoryStatus;
  superseded_by: string | null;
  embedding: Uint8Array;
  embedding_model: string;
  created_at: string;
  updated_at: string;
  last_recalled_at: string | null;
  recall_count: number;
}

function encodeEmbedding(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

function decodeEmbedding(blob: Uint8Array): Float32Array {
  const aligned = new Uint8Array(blob.byteLength);
  aligned.set(blob);
  return new Float32Array(aligned.buffer);
}

export class MemoryStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string, options?: { readOnly?: boolean }) {
    const readOnly = options?.readOnly ?? false;
    if (!readOnly && dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath, { readOnly });
    if (!readOnly) {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
      this.migrate();
    } else {
      this.db.exec('PRAGMA busy_timeout = 1000;');
    }
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
    const version = row?.user_version ?? 0;
    if (version >= CURRENT_SCHEMA_VERSION) return;

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        workspace_key TEXT NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('decision', 'convention', 'architecture', 'gotcha', 'summary', 'preference')),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        source_path TEXT,
        source_mtime_ms INTEGER,
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'deleted')),
        superseded_by TEXT REFERENCES memories(id) ON DELETE SET NULL,
        embedding BLOB NOT NULL,
        embedding_model TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_recalled_at TEXT,
        recall_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_memories_ws_status ON memories(workspace_key, status);
      CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(workspace_key, content_hash);

      CREATE TABLE IF NOT EXISTS memory_tags (
        memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY (memory_id, tag)
      );
      CREATE INDEX IF NOT EXISTS idx_memory_tags_tag ON memory_tags(tag, memory_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        title,
        content,
        content='memories',
        content_rowid='rowid',
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF title, content ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
        INSERT INTO memories_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
      END;

      CREATE TABLE IF NOT EXISTS memory_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_key TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('remember', 'recall', 'forget', 'update', 'session_inject')),
        memory_id TEXT,
        query_text TEXT,
        result_count INTEGER NOT NULL DEFAULT 0,
        returned_chars INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_events_ws ON memory_events(workspace_key, created_at);

      PRAGMA user_version = 1;
    `);
  }

  close(): void {
    this.db.close();
  }

  private hydrateTags(memoryIds: readonly string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    if (memoryIds.length === 0) return map;
    const placeholders = memoryIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT memory_id, tag FROM memory_tags WHERE memory_id IN (${placeholders}) ORDER BY tag ASC`)
      .all(...memoryIds) as Array<{ memory_id: string; tag: string }>;
    for (const row of rows) {
      const existing = map.get(row.memory_id);
      if (existing) existing.push(row.tag);
      else map.set(row.memory_id, [row.tag]);
    }
    return map;
  }

  private mapRow(row: MemoryRow, tags: string[]): MemoryRecord {
    return {
      id: row.id,
      workspaceKey: row.workspace_key,
      category: row.category,
      title: row.title,
      content: row.content,
      contentHash: row.content_hash,
      sourcePath: row.source_path,
      sourceMtimeMs: row.source_mtime_ms,
      pinned: row.pinned === 1,
      status: row.status,
      supersededBy: row.superseded_by,
      embedding: decodeEmbedding(row.embedding),
      embeddingModel: row.embedding_model,
      tags,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastRecalledAt: row.last_recalled_at,
      recallCount: row.recall_count,
    };
  }

  findWorkspaceKeyById(id: string): string | null {
    const row = this.db.prepare('SELECT workspace_key FROM memories WHERE id = ? LIMIT 1').get(id) as
      | { workspace_key: string }
      | undefined;
    return row?.workspace_key ?? null;
  }

  findActiveByHash(workspaceKey: string, contentHash: string): MemoryRecord | null {
    const row = this.db
      .prepare("SELECT * FROM memories WHERE workspace_key = ? AND content_hash = ? AND status = 'active' LIMIT 1")
      .get(workspaceKey, contentHash) as MemoryRow | undefined;
    if (!row) return null;
    const tags = this.hydrateTags([row.id]).get(row.id) ?? [];
    return this.mapRow(row, tags);
  }

  listActiveForWorkspaces(workspaceKeys: readonly string[], category?: MemoryCategory): MemoryRecord[] {
    if (workspaceKeys.length === 0) return [];
    const placeholders = workspaceKeys.map(() => '?').join(', ');
    const params: Array<string> = [...workspaceKeys];
    let sql = `SELECT * FROM memories WHERE workspace_key IN (${placeholders}) AND status = 'active'`;
    if (category) {
      sql += ' AND category = ?';
      params.push(category);
    }
    sql += ' ORDER BY pinned DESC, updated_at DESC';
    const rows = this.db.prepare(sql).all(...params) as unknown as MemoryRow[];
    const tagsMap = this.hydrateTags(rows.map((r) => r.id));
    return rows.map((row) => this.mapRow(row, tagsMap.get(row.id) ?? []));
  }

  listSummaries(workspaceKey: string, limit = 50): MemorySummary[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_key, category, title, pinned, source_path, source_mtime_ms, updated_at, recall_count FROM memories WHERE workspace_key = ? AND status = 'active' ORDER BY pinned DESC, updated_at DESC LIMIT ?",
      )
      .all(workspaceKey, limit) as Array<{
      id: string;
      workspace_key: string;
      category: MemoryCategory;
      title: string;
      pinned: number;
      source_path: string | null;
      source_mtime_ms: number | null;
      updated_at: string;
      recall_count: number;
    }>;
    const tagsMap = this.hydrateTags(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      workspaceKey: r.workspace_key,
      category: r.category,
      title: r.title,
      pinned: r.pinned === 1,
      sourcePath: r.source_path,
      sourceMtimeMs: r.source_mtime_ms,
      updatedAt: r.updated_at,
      recallCount: r.recall_count,
      tags: tagsMap.get(r.id) ?? [],
    }));
  }

  countActive(workspaceKey: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM memories WHERE workspace_key = ? AND status = 'active'")
      .get(workspaceKey) as { count: number };
    return row.count;
  }

  searchFtsIds(ftsQuery: string, workspaceKeys: readonly string[], limit = 30): string[] {
    if (workspaceKeys.length === 0) return [];
    const placeholders = workspaceKeys.map(() => '?').join(', ');
    const sql = `
      SELECT m.id
      FROM memories_fts f
      JOIN memories m ON m.rowid = f.rowid
      WHERE memories_fts MATCH ?
        AND m.workspace_key IN (${placeholders})
        AND m.status = 'active'
      ORDER BY bm25(memories_fts) ASC
      LIMIT ?
    `;
    const rows = this.db.prepare(sql).all(ftsQuery, ...workspaceKeys, limit) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  insertMemory(record: Omit<MemoryRecord, 'lastRecalledAt' | 'recallCount' | 'status' | 'supersededBy'>, supersedesId?: string): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO memories (
            id, workspace_key, category, title, content, content_hash,
            source_path, source_mtime_ms, pinned, status, superseded_by,
            embedding, embedding_model, created_at, updated_at, last_recalled_at, recall_count
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, NULL, 0)`,
        )
        .run(
          record.id,
          record.workspaceKey,
          record.category,
          record.title,
          record.content,
          record.contentHash,
          record.sourcePath,
          record.sourceMtimeMs,
          record.pinned ? 1 : 0,
          encodeEmbedding(record.embedding),
          record.embeddingModel,
          record.createdAt,
          record.updatedAt,
        );

      const insertTag = this.db.prepare('INSERT OR IGNORE INTO memory_tags (memory_id, tag) VALUES (?, ?)');
      for (const tag of record.tags) {
        insertTag.run(record.id, tag);
      }

      if (supersedesId) {
        this.db
          .prepare(
            "UPDATE memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ? AND workspace_key = ? AND status = 'active'",
          )
          .run(record.id, record.updatedAt, supersedesId, record.workspaceKey);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  updateMemoryContent(
    id: string,
    fields: {
      title: string;
      content: string;
      contentHash: string;
      sourcePath: string | null;
      sourceMtimeMs: number | null;
      pinned: boolean;
      embedding: Float32Array;
      embeddingModel: string;
      tags: string[];
      updatedAt: string;
    },
  ): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE memories
           SET title = ?, content = ?, content_hash = ?, source_path = ?, source_mtime_ms = ?,
               pinned = ?, embedding = ?, embedding_model = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          fields.title,
          fields.content,
          fields.contentHash,
          fields.sourcePath,
          fields.sourceMtimeMs,
          fields.pinned ? 1 : 0,
          encodeEmbedding(fields.embedding),
          fields.embeddingModel,
          fields.updatedAt,
          id,
        );

      this.db.prepare('DELETE FROM memory_tags WHERE memory_id = ?').run(id);
      const insertTag = this.db.prepare('INSERT OR IGNORE INTO memory_tags (memory_id, tag) VALUES (?, ?)');
      for (const tag of fields.tags) {
        insertTag.run(id, tag);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  recordRecallHits(ids: readonly string[], nowIso: string): void {
    if (ids.length === 0) return;
    const stmt = this.db.prepare('UPDATE memories SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      for (const id of ids) {
        stmt.run(nowIso, id);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  deleteByIds(ids: readonly string[], hard: boolean, nowIso: string): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(', ');
    if (hard) {
      const info = this.db.prepare(`DELETE FROM memories WHERE id IN (${placeholders})`).run(...ids);
      return Number(info.changes);
    }
    const info = this.db
      .prepare(`UPDATE memories SET status = 'deleted', updated_at = ? WHERE id IN (${placeholders}) AND status = 'active'`)
      .run(nowIso, ...ids);
    return Number(info.changes);
  }

  logEvent(event: {
    workspaceKey: string;
    eventType: MemoryEventType;
    memoryId?: string | null;
    queryText?: string | null;
    resultCount?: number;
    returnedChars?: number;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO memory_events (workspace_key, event_type, memory_id, query_text, result_count, returned_chars, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.workspaceKey,
        event.eventType,
        event.memoryId ?? null,
        event.queryText ?? null,
        event.resultCount ?? 0,
        event.returnedChars ?? 0,
        event.createdAt,
      );
  }

  getWorkspaceMetrics(workspaceKey: string): {
    supersededCount: number;
    totalRecalls: number;
    totalReturnedChars: number;
  } {
    const sup = this.db
      .prepare("SELECT COUNT(*) AS count FROM memories WHERE workspace_key = ? AND status = 'superseded'")
      .get(workspaceKey) as { count: number };
    const ev = this.db
      .prepare(
        "SELECT COUNT(*) AS total_recalls, COALESCE(SUM(returned_chars), 0) AS total_chars FROM memory_events WHERE workspace_key = ? AND event_type = 'recall'",
      )
      .get(workspaceKey) as { total_recalls: number; total_chars: number };
    return {
      supersededCount: sup.count,
      totalRecalls: ev.total_recalls,
      totalReturnedChars: ev.total_chars,
    };
  }
}
