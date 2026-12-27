import os from 'node:os';
import path from 'node:path';

export function resolveDataDir(explicitDir?: string, argv: readonly string[] = []): string {
  const explicit = explicitDir?.trim();
  if (explicit) return path.resolve(explicit);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      if (value) return path.resolve(value);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      return path.resolve(argv[i + 1]!);
    }
  }

  const envDir = process.env.PLUGIN_DATA?.trim() || process.env.VECTOR_MEMORY_DATA_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  return path.join(os.homedir(), '.vector-memory-data');
}

export function resolveModelCacheDir(): string {
  const envCache = process.env.VECTOR_MEMORY_CACHE_DIR?.trim();
  if (envCache) return path.resolve(envCache);
  return path.join(os.homedir(), '.cache', 'antigravity-vector-memory', 'models');
}
