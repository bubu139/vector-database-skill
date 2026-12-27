import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { resolveDataDir } from './config.js';
import { LocalOnnxEmbedder } from './embedder.js';
import { MemoryService } from './service.js';
import { MemoryStore } from './store.js';
import { LIMITS, MEMORY_CATEGORIES } from './types.js';

function textResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function startServer(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const dataDir = resolveDataDir(undefined, argv);
  const dbPath = path.join(dataDir, 'memory.sqlite');
  const store = new MemoryStore(dbPath);
  const embedder = new LocalOnnxEmbedder(dataDir);
  const service = new MemoryService(store, embedder);

  const server = new McpServer({
    name: 'vector-memory',
    version: '0.1.0',
  });

  server.tool(
    'memory_remember',
    'Store or update a concise distilled memory (decision, convention, architecture, gotcha, summary, preference) scoped to a workspace or "global".',
    {
      workspace: z.string().describe('Absolute workspace root path, or "global" for cross-project preferences'),
      title: z.string().describe('Short one-line memory title'),
      content: z.string().describe(`Distilled fact or decision (max ${LIMITS.MAX_CONTENT_CHARS} chars, no secrets or raw logs)`),
      category: z.enum(MEMORY_CATEGORIES),
      tags: z.array(z.string()).optional(),
      source_path: z.string().optional().describe('Optional workspace-relative file path for automatic staleness checks'),
      pinned: z.boolean().optional().describe('Pin in compact SessionStart index'),
      supersedes_id: z.string().optional().describe('Optional older memory ID replaced by this entry'),
    },
    async (args) => {
      const res = await service.remember({
        workspace: args.workspace,
        title: args.title,
        content: args.content,
        category: args.category,
        tags: args.tags,
        sourcePath: args.source_path,
        pinned: args.pinned,
        supersedesId: args.supersedes_id,
      });
      if (!res.ok) return textResult(`Error: ${res.error}`, true);
      return textResult(`${res.data.action}: id=${res.data.id} workspace=${res.data.workspaceKey}`);
    },
  );

  server.tool(
    'memory_recall',
    'Retrieve relevant workspace memories via hybrid semantic vector + FTS5 search with token budget cap and staleness flags.',
    {
      workspace: z.string().describe('Absolute workspace root path, or "global"'),
      query: z.string().describe('Focused search query'),
      limit: z.number().int().min(1).max(LIMITS.MAX_RECALL_LIMIT).optional(),
      max_chars: z.number().int().min(200).max(LIMITS.MAX_RETURNED_CHARS).optional(),
      category: z.enum(MEMORY_CATEGORIES).optional(),
      tags: z.array(z.string()).optional(),
      include_global: z.boolean().optional(),
    },
    async (args) => {
      const res = await service.recall({
        workspace: args.workspace,
        query: args.query,
        limit: args.limit,
        maxChars: args.max_chars,
        category: args.category,
        tags: args.tags,
        includeGlobal: args.include_global,
      });
      if (!res.ok) return textResult(`Error: ${res.error}`, true);
      return textResult(res.data.formatted);
    },
  );

  server.tool(
    'memory_forget',
    'Delete a memory by ID or prune stale entries for a workspace.',
    {
      id: z.string().optional().describe('Specific memory ID to delete'),
      workspace: z.string().optional().describe('Workspace root path (required when stale_only is true)'),
      stale_only: z.boolean().optional().describe('Remove only entries whose source_path changed or disappeared'),
      hard: z.boolean().optional().describe('Permanently remove rows instead of soft-delete'),
    },
    async (args) => {
      const res = service.forget({
        id: args.id,
        workspace: args.workspace,
        staleOnly: args.stale_only,
        hard: args.hard,
      });
      if (!res.ok) return textResult(`Error: ${res.error}`, true);
      return textResult(`Deleted ${res.data.deletedCount} memory item(s).${res.data.ids.length > 0 ? ` IDs: ${res.data.ids.join(', ')}` : ''}`);
    },
  );

  server.tool(
    'memory_manage',
    'Inspect or maintain workspace memories: list entries, view recall/token stats, prune stale items, or export Markdown.',
    {
      action: z.enum(['list', 'stats', 'prune_stale', 'export']),
      workspace: z.string().describe('Absolute workspace root path, or "global"'),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async (args) => {
      if (args.action === 'list') {
        const res = service.list(args.workspace, args.limit ?? 50);
        if (!res.ok) return textResult(`Error: ${res.error}`, true);
        if (res.data.length === 0) return textResult('No active memories for this workspace.');
        const lines = res.data.map((m) => {
          const flags = [m.category, m.pinned ? 'pinned' : null, m.staleReason ? `STALE(${m.staleReason})` : null].filter(Boolean).join('|');
          return `- ${m.id} [${flags}] ${m.title} (recalls:${m.recallCount})`;
        });
        return textResult(lines.join('\n'));
      }

      if (args.action === 'stats') {
        const res = service.stats(args.workspace);
        if (!res.ok) return textResult(`Error: ${res.error}`, true);
        const s = res.data;
        const estTokens = Math.round(s.totalReturnedChars / 4);
        return textResult(
          `workspace=${s.workspaceKey}\nactive=${s.activeCount} pinned=${s.pinnedCount} stale=${s.staleCount} superseded=${s.supersededCount}\nrecalls=${s.totalRecalls} returned_chars=${s.totalReturnedChars} (~${estTokens} tokens)\nmodels=${s.embeddingModels.join(', ') || 'none'}`,
        );
      }

      if (args.action === 'prune_stale') {
        const res = service.forget({ workspace: args.workspace, staleOnly: true });
        if (!res.ok) return textResult(`Error: ${res.error}`, true);
        return textResult(`Pruned ${res.data.deletedCount} stale memory item(s).`);
      }

      const res = service.exportMarkdown(args.workspace);
      if (!res.ok) return textResult(`Error: ${res.error}`, true);
      return textResult(res.data);
    },
  );

  const shutdown = () => {
    try {
      store.close();
    } catch {
      // Ignore double-close on signal teardown.
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isDirectRun) {
  startServer().catch((err) => {
    process.stderr.write(`vector-memory server failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
