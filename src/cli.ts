import path from 'node:path';
import { resolveDataDir } from './config.js';
import { LocalOnnxEmbedder } from './embedder.js';
import { MemoryService } from './service.js';
import { MemoryStore } from './store.js';
import { MEMORY_CATEGORIES, type MemoryCategory } from './types.js';

interface CliOptions {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags.set(arg.slice(2), next);
          i++;
        } else {
          flags.set(arg.slice(2), true);
        }
      }
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0] ?? 'help',
    positionals: positionals.slice(1),
    flags,
  };
}

function getStringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  return typeof val === 'string' ? val : undefined;
}

function printUsage(): void {
  process.stdout.write(
    [
      'Usage: node dist/cli.js <command> [options]',
      '',
      'Commands:',
      '  warmup                                         Pre-download and cache the local ONNX embedding model',
      '  remember --title <t> --content <c> --category <cat> [--workspace <dir>] [--source <path>] [--tags a,b] [--pinned]',
      '  recall <query> [--workspace <dir>] [--limit <n>] [--max-chars <n>]',
      '  list [--workspace <dir>]',
      '  stats [--workspace <dir>]',
      '  forget <id> [--hard]',
      '  prune-stale [--workspace <dir>] [--hard]',
      '  export [--workspace <dir>]',
      '',
      'Global option: --data-dir <path> (defaults to PLUGIN_DATA or ~/.vector-memory-data)',
    ].join('\n') + '\n',
  );
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  if (command === 'help' || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  const dataDir = resolveDataDir(getStringFlag(flags, 'data-dir'));
  const embedder = new LocalOnnxEmbedder(dataDir);

  if (command === 'warmup') {
    process.stdout.write(`Loading embedding model "${embedder.modelName}" into ${path.join(dataDir, 'models')}...\n`);
    const vec = await embedder.embedQuery('warmup');
    process.stdout.write(`Ready (${vec.length} dimensions).\n`);
    return;
  }

  const workspace = getStringFlag(flags, 'workspace') ?? process.cwd();
  const store = new MemoryStore(path.join(dataDir, 'memory.sqlite'));
  const service = new MemoryService(store, embedder);

  try {
    if (command === 'remember') {
      const title = getStringFlag(flags, 'title') ?? '';
      const content = getStringFlag(flags, 'content') ?? '';
      const category = (getStringFlag(flags, 'category') ?? 'summary') as MemoryCategory;
      if (!MEMORY_CATEGORIES.includes(category)) {
        process.stderr.write(`Invalid category. Allowed: ${MEMORY_CATEGORIES.join(', ')}\n`);
        process.exitCode = 1;
        return;
      }
      const tagsRaw = getStringFlag(flags, 'tags');
      const res = await service.remember({
        workspace,
        title,
        content,
        category,
        tags: tagsRaw ? tagsRaw.split(',') : undefined,
        sourcePath: getStringFlag(flags, 'source'),
        pinned: Boolean(flags.get('pinned')),
      });
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`${res.data.action}: id=${res.data.id} workspace=${res.data.workspaceKey}\n`);
      return;
    }

    if (command === 'recall') {
      const query = positionals.join(' ');
      const limitStr = getStringFlag(flags, 'limit');
      const maxCharsStr = getStringFlag(flags, 'max-chars');
      const res = await service.recall({
        workspace,
        query,
        limit: limitStr ? Number.parseInt(limitStr, 10) : undefined,
        maxChars: maxCharsStr ? Number.parseInt(maxCharsStr, 10) : undefined,
      });
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`${res.data.formatted}\n`);
      return;
    }

    if (command === 'list') {
      const res = service.list(workspace);
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      if (res.data.length === 0) {
        process.stdout.write('No active memories.\n');
        return;
      }
      for (const m of res.data) {
        const stale = m.staleReason ? ` [STALE: ${m.staleReason}]` : '';
        process.stdout.write(`${m.id}  [${m.category}${m.pinned ? '|pinned' : ''}]  ${m.title}${stale}\n`);
      }
      return;
    }

    if (command === 'stats') {
      const res = service.stats(workspace);
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`${JSON.stringify(res.data, null, 2)}\n`);
      return;
    }

    if (command === 'forget') {
      const id = positionals[0];
      const res = service.forget({ id, hard: Boolean(flags.get('hard')) });
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`Deleted ${res.data.deletedCount} item(s).\n`);
      return;
    }

    if (command === 'prune-stale') {
      const res = service.forget({ workspace, staleOnly: true, hard: Boolean(flags.get('hard')) });
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`Pruned ${res.data.deletedCount} stale item(s).\n`);
      return;
    }

    if (command === 'export') {
      const res = service.exportMarkdown(workspace);
      if (!res.ok) {
        process.stderr.write(`Error: ${res.error}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(res.data);
      return;
    }

    process.stderr.write(`Unknown command: ${command}\n`);
    printUsage();
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

main().catch((err) => {
  process.stderr.write(`CLI failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
