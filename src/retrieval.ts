import fs from 'node:fs';
import { LIMITS, type MemoryRecord, type RecallHit } from './types.js';
import { resolveSafeSourcePath, truncateCodepoints } from './text.js';

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
  }
  return dot;
}

export function checkStaleness(record: Pick<MemoryRecord, 'workspaceKey' | 'sourcePath' | 'sourceMtimeMs' | 'updatedAt'>): string | null {
  if (!record.sourcePath || record.sourceMtimeMs === null) return null;
  const resolved = resolveSafeSourcePath(record.workspaceKey, record.sourcePath);
  if (!resolved) return 'invalid source_path outside workspace';
  try {
    const stat = fs.statSync(resolved.absolutePath);
    if (Math.floor(stat.mtimeMs) !== record.sourceMtimeMs) {
      return `source file ${record.sourcePath} modified since ${record.updatedAt.slice(0, 10)}`;
    }
    return null;
  } catch {
    return `source file ${record.sourcePath} no longer exists`;
  }
}

export function rankHybridCandidates(
  candidates: readonly MemoryRecord[],
  queryEmbedding: Float32Array,
  queryModel: string,
  ftsOrderedIds: readonly string[],
  limit: number,
  requiredTags?: readonly string[],
): RecallHit[] {
  const tagSet = requiredTags && requiredTags.length > 0 ? new Set(requiredTags) : null;
  const filtered = tagSet
    ? candidates.filter((m) => m.tags.some((t) => tagSet.has(t)))
    : [...candidates];

  if (filtered.length === 0) return [];

  const vectorScored = filtered
    .map((memory) => ({
      memory,
      vectorScore: memory.embeddingModel === queryModel ? cosineSimilarity(queryEmbedding, memory.embedding) : 0,
    }))
    .sort((a, b) => b.vectorScore - a.vectorScore);

  const vectorRankById = new Map<string, number>();
  const vectorScoreById = new Map<string, number>();
  vectorScored.forEach((item, idx) => {
    vectorRankById.set(item.memory.id, idx + 1);
    vectorScoreById.set(item.memory.id, item.vectorScore);
  });

  const ftsRankById = new Map<string, number>();
  ftsOrderedIds.forEach((id, idx) => {
    ftsRankById.set(id, idx + 1);
  });

  const ranked: RecallHit[] = filtered.map((memory) => {
    const vRank = vectorRankById.get(memory.id) ?? filtered.length + 1;
    const fRank = ftsRankById.get(memory.id) ?? null;
    const vecComponent = LIMITS.VECTOR_WEIGHT / (LIMITS.RRF_K + vRank);
    const ftsComponent = fRank !== null ? LIMITS.FTS_WEIGHT / (LIMITS.RRF_K + fRank) : 0;
    const pinBoost = memory.pinned ? 0.002 : 0;
    return {
      memory,
      score: vecComponent + ftsComponent + pinBoost,
      vectorScore: vectorScoreById.get(memory.id) ?? 0,
      ftsRank: fRank,
      staleReason: checkStaleness(memory),
    };
  });

  ranked.sort((a, b) => b.score - a.score || b.vectorScore - a.vectorScore);
  return ranked.slice(0, limit);
}

export function formatRecallOutput(hits: readonly RecallHit[], maxChars: number): { formatted: string; returnedChars: number } {
  if (hits.length === 0) {
    const empty = 'No relevant workspace memories found.';
    return { formatted: empty, returnedChars: empty.length };
  }

  const sections: string[] = [];
  let usedChars = 0;

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]!;
    const m = hit.memory;
    const scopeLabel = m.workspaceKey === LIMITS.GLOBAL_WORKSPACE ? 'global' : 'workspace';
    const tagsPart = m.tags.length > 0 ? ` #${m.tags.join(' #')}` : '';
    const srcPart = m.sourcePath ? ` (${m.sourcePath})` : '';
    const staleLine = hit.staleReason ? `\n[STALE: ${hit.staleReason} — verify file before trusting]` : '';
    const header = `[${i + 1}] (${m.category}|${scopeLabel}|id:${m.id}) ${m.title}${srcPart}${tagsPart}${staleLine}\n`;

    const remaining = maxChars - usedChars - header.length - 2;
    if (remaining <= 40) {
      if (sections.length === 0) {
        sections.push(truncateCodepoints(`${header}${m.content}`, maxChars));
      }
      break;
    }

    const body = truncateCodepoints(m.content, remaining);
    const block = `${header}${body}`;
    sections.push(block);
    usedChars += block.length + 2;
  }

  const formatted = sections.join('\n\n');
  return { formatted, returnedChars: formatted.length };
}
