import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { l2Normalize } from '../src/embedder.js';
import { MemoryStore } from '../src/store.js';
import { computeContentHash, normalizeWorkspaceKey } from '../src/text.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const HOOK_SCRIPT = path.join(REPO_ROOT, 'dist', 'hook-session-start.js');
const SERVER_SCRIPT = path.join(REPO_ROOT, 'dist', 'server.js');

describe('SessionStart hook and MCP Stdio server contract', () => {
  let tmpDir: string;
  let dataDir: string;
  let workspaceDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-e2e-'));
    dataDir = path.join(tmpDir, 'plugin-data');
    workspaceDir = path.join(tmpDir, 'demo-workspace');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('SessionStart hook emits empty JSON when DB has no entries, and injects compact summary when populated', () => {
    const emptyOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ workspacePaths: [workspaceDir] }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(emptyOut), {});

    const store = new MemoryStore(path.join(dataDir, 'memory.sqlite'));
    const wsKey = normalizeWorkspaceKey(workspaceDir);
    const now = new Date().toISOString();
    store.insertMemory({
      id: 'seed-001',
      workspaceKey: wsKey,
      category: 'decision',
      title: 'Use built-in node:sqlite',
      content: 'Zero native addons; WAL + FTS5 + Float32 BLOB.',
      contentHash: computeContentHash(wsKey, 'Use built-in node:sqlite', 'Zero native addons; WAL + FTS5 + Float32 BLOB.'),
      sourcePath: null,
      sourceMtimeMs: null,
      pinned: true,
      embedding: l2Normalize(new Float32Array([1, 0, 0, 0])),
      embeddingModel: 'test',
      tags: ['db'],
      createdAt: now,
      updatedAt: now,
    });
    store.close();

    const populatedOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ workspacePaths: [workspaceDir] }),
      env: { ...process.env, PLUGIN_DATA: dataDir },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(populatedOut) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    assert.equal(parsed.injectSteps?.length, 1);
    const text = parsed.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    assert.match(text, /Use built-in node:sqlite/);
    assert.match(text, /memory_recall/);
  });

  it('MCP server exposes exactly the 4 memory tools and answers memory_manage stats over Stdio', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_SCRIPT, `--data-dir=${dataDir}`],
      env: { ...process.env, PLUGIN_DATA: dataDir },
    });
    const client = new Client({ name: 'test-client', version: '0.1.0' }, { capabilities: {} });

    await client.connect(transport);
    try {
      const toolsResp = await client.listTools();
      const names = toolsResp.tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['memory_forget', 'memory_manage', 'memory_recall', 'memory_remember']);

      const statsResp = await client.callTool({
        name: 'memory_manage',
        arguments: { action: 'stats', workspace: workspaceDir },
      });
      const content = statsResp.content as Array<{ type: string; text?: string }>;
      const firstText = content[0]?.text ?? '';
      assert.match(firstText, /active=1/);
      assert.match(firstText, /pinned=1/);
    } finally {
      await client.close();
    }
  });
});
