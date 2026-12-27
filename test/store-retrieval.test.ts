import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { l2Normalize } from '../src/embedder.js';
import { MemoryService } from '../src/service.js';
import { MemoryStore } from '../src/store.js';
import type { Embedder } from '../src/types.js';

class DeterministicTestEmbedder implements Embedder {
  readonly modelName = 'test-deterministic-v1';

  private encode(text: string): Float32Array {
    const vec = new Float32Array(16);
    const words = text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    for (const word of words) {
      let hash = 2166136261;
      for (const ch of word) {
        hash ^= ch.codePointAt(0) ?? 0;
        hash = Math.imul(hash, 16777619);
      }
      const bucket = Math.abs(hash) % vec.length;
      vec[bucket] = (vec[bucket] ?? 0) + 1;
    }
    return l2Normalize(vec);
  }

  async embedPassage(text: string): Promise<Float32Array> {
    return this.encode(text);
  }

  async embedQuery(text: string): Promise<Float32Array> {
    return this.encode(text);
  }
}

describe('MemoryStore + MemoryService lifecycle', () => {
  let tmpDir: string;
  let workspaceDir: string;
  let store: MemoryStore;
  let service: MemoryService;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-suite-'));
    workspaceDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'src', 'auth.ts'), 'export const mode = "jwt";\n', 'utf8');
    store = new MemoryStore(path.join(tmpDir, 'memory.sqlite'));
    service = new MemoryService(store, new DeterministicTestEmbedder());
  });

  after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects secrets and oversize content before persisting', async () => {
    const secretRes = await service.remember({
      workspace: workspaceDir,
      title: 'API config',
      content: 'Use token ghp_1234567890abcdefghij1234567890 for deploys',
      category: 'convention',
    });
    assert.equal(secretRes.ok, false);
    assert.match(secretRes.error, /secret/i);

    const longRes = await service.remember({
      workspace: workspaceDir,
      title: 'Dump',
      content: 'x'.repeat(2005),
      category: 'summary',
    });
    assert.equal(longRes.ok, false);
    assert.match(longRes.error, /exceeds/i);
  });

  it('stores, deduplicates, recalls via hybrid vector + Vietnamese FTS5, and enforces maxChars', async () => {
    const first = await service.remember({
      workspace: workspaceDir,
      title: 'Kiến trúc xác thực JWT',
      content: 'Dùng access token 15 phút và refresh cookie HttpOnly xoay vòng.',
      category: 'architecture',
      tags: ['auth', 'security'],
      sourcePath: 'src/auth.ts',
      pinned: true,
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.data.action, 'created');
    assert.ok(first.data.sourceMtimeMs !== null);

    const duplicate = await service.remember({
      workspace: workspaceDir,
      title: 'Kiến trúc xác thực JWT',
      content: 'Dùng access token 15 phút và refresh cookie HttpOnly xoay vòng.',
      category: 'architecture',
      tags: ['auth'],
      sourcePath: 'src/auth.ts',
    });
    assert.equal(duplicate.ok, true);
    if (!duplicate.ok) return;
    assert.equal(duplicate.data.action, 'updated_duplicate');
    assert.equal(duplicate.data.id, first.data.id);

    await service.remember({
      workspace: 'global',
      title: 'Commit style',
      content: 'Use imperative English commit messages without model trailers.',
      category: 'preference',
      tags: ['git'],
    });

    const recall = await service.recall({
      workspace: workspaceDir,
      query: 'kien truc xac thuc jwt',
      limit: 5,
      maxChars: 260,
    });
    assert.equal(recall.ok, true);
    if (!recall.ok) return;
    assert.ok(recall.data.hits.length >= 1);
    assert.equal(recall.data.hits[0]?.memory.id, first.data.id);
    assert.equal(recall.data.hits[0]?.staleReason, null);
    assert.ok(recall.data.returnedChars <= 260);
  });

  it('flags stale memories when source file changes and prunes them cleanly', async () => {
    const targetFile = path.join(workspaceDir, 'src', 'auth.ts');
    const currentStat = fs.statSync(targetFile);
    const futureTime = new Date(currentStat.mtimeMs + 5000);
    fs.writeFileSync(targetFile, 'export const mode = "session";\n', 'utf8');
    fs.utimesSync(targetFile, futureTime, futureTime);

    const recall = await service.recall({
      workspace: workspaceDir,
      query: 'xác thực JWT',
      includeGlobal: false,
    });
    assert.equal(recall.ok, true);
    if (!recall.ok) return;
    assert.equal(recall.data.staleCount, 1);
    assert.match(recall.data.formatted, /\[STALE:/);

    const statsBefore = service.stats(workspaceDir);
    assert.equal(statsBefore.ok, true);
    if (statsBefore.ok) {
      assert.equal(statsBefore.data.staleCount, 1);
      assert.ok(statsBefore.data.totalRecalls >= 2);
    }

    const pruned = service.forget({ workspace: workspaceDir, staleOnly: true });
    assert.equal(pruned.ok, true);
    if (pruned.ok) assert.equal(pruned.data.deletedCount, 1);

    const listed = service.list(workspaceDir);
    assert.equal(listed.ok, true);
    if (listed.ok) assert.equal(listed.data.length, 0);
  });

  it('supersedes an existing memory when supersedesId is provided', async () => {
    const oldMem = await service.remember({
      workspace: workspaceDir,
      title: 'Database choice',
      content: 'Start with SQLite WAL mode for local persistence.',
      category: 'decision',
    });
    assert.equal(oldMem.ok, true);
    if (!oldMem.ok) return;

    const newMem = await service.remember({
      workspace: workspaceDir,
      title: 'Database choice v2',
      content: 'Use built-in node:sqlite with FTS5 unicode61 tokenizer and Float32 BLOB embeddings.',
      category: 'decision',
      supersedesId: oldMem.data.id,
    });
    assert.equal(newMem.ok, true);
    if (!newMem.ok) return;

    const stats = service.stats(workspaceDir);
    assert.equal(stats.ok, true);
    if (stats.ok) {
      assert.equal(stats.data.activeCount, 1);
      assert.equal(stats.data.supersededCount, 1);
    }

    const hardDeleted = service.forget({ id: newMem.data.id, hard: true });
    assert.equal(hardDeleted.ok, true);
    if (hardDeleted.ok) assert.equal(hardDeleted.data.deletedCount, 1);
  });

  it('never returns empty text when hits exist under a tight maxChars cap', async () => {
    const saved = await service.remember({
      workspace: workspaceDir,
      title: 'A very descriptive architectural decision title about token budgets and retrieval formatting',
      content: 'Detailed body explaining how compact formatting enforces strict character caps without dropping the primary hit.',
      category: 'architecture',
      tags: ['tokens', 'retrieval', 'formatting'],
    });
    assert.equal(saved.ok, true);

    const recalled = await service.recall({
      workspace: workspaceDir,
      query: 'token budgets retrieval formatting',
      maxChars: 200,
      includeGlobal: false,
    });
    assert.equal(recalled.ok, true);
    if (!recalled.ok) return;
    assert.equal(recalled.data.hits.length, 1);
    assert.ok(recalled.data.formatted.length > 0);
    assert.ok(recalled.data.returnedChars <= 200);
  });
});
