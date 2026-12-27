import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from './config.js';
import { MemoryStore } from './store.js';
import { normalizeWorkspaceKey, truncateCodepoints } from './text.js';
import { LIMITS } from './types.js';

interface SessionStartInput {
  workspacePaths?: string[];
  cwd?: string;
}

function readStdinSync(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function main(): void {
  const raw = readStdinSync().trim();
  let input: SessionStartInput = {};
  if (raw) {
    try {
      input = JSON.parse(raw) as SessionStartInput;
    } catch {
      process.stdout.write('{}\n');
      return;
    }
  }

  const workspace = input.workspacePaths?.[0] || input.cwd;
  if (!workspace) {
    process.stdout.write('{}\n');
    return;
  }

  const dbPath = path.join(resolveDataDir(), 'memory.sqlite');
  if (!fs.existsSync(dbPath)) {
    process.stdout.write('{}\n');
    return;
  }

  let store: MemoryStore | null = null;
  try {
    store = new MemoryStore(dbPath, { readOnly: true });
    const workspaceKey = normalizeWorkspaceKey(workspace);
    const total = store.countActive(workspaceKey);
    if (total === 0) {
      process.stdout.write('{}\n');
      return;
    }

    const top = store.listSummaries(workspaceKey, LIMITS.SESSION_START_TITLES);
    const titles = top.map((m) => `${m.pinned ? '*' : ''}${truncateCodepoints(m.title, 64)} [${m.category}]`).join('; ');
    const message = `Vector memory active for this workspace (${total} item${total === 1 ? '' : 's'}). Highlights: ${titles}. Call memory_recall with workspace "${workspace}" before broad file scans.`;

    process.stdout.write(
      `${JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: message,
            },
          },
        ],
      })}\n`,
    );
  } catch {
    process.stdout.write('{}\n');
  } finally {
    try {
      store?.close();
    } catch {
      // Fail open on close.
    }
  }
}

main();
