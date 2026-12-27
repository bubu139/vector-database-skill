import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import {
  LIMITS,
  MEMORY_CATEGORIES,
  type Embedder,
  type MemorySummary,
  type RecallInput,
  type RecallOutcome,
  type RememberInput,
  type RememberOutcome,
  type Result,
  type WorkspaceStats,
} from './types.js';
import {
  buildSafeFtsQuery,
  codepointLength,
  computeContentHash,
  detectSecret,
  normalizeTags,
  normalizeText,
  normalizeWorkspaceKey,
  resolveSafeSourcePath,
} from './text.js';
import { checkStaleness, cosineSimilarity, formatRecallOutput, rankHybridCandidates } from './retrieval.js';
import { MemoryStore } from './store.js';

export class MemoryService {
  constructor(
    private readonly store: MemoryStore,
    private readonly embedder: Embedder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async remember(input: RememberInput): Promise<Result<RememberOutcome>> {
    try {
      const workspaceKey = normalizeWorkspaceKey(input.workspace);
      const title = normalizeText(input.title);
      const content = normalizeText(input.content);

      if (!title) return { ok: false, error: 'title is required' };
      if (!content) return { ok: false, error: 'content is required' };
      if (!MEMORY_CATEGORIES.includes(input.category)) {
        return { ok: false, error: `invalid category: ${input.category}` };
      }
      if (codepointLength(title) > LIMITS.MAX_TITLE_CHARS) {
        return { ok: false, error: `title exceeds ${LIMITS.MAX_TITLE_CHARS} characters` };
      }
      if (codepointLength(content) > LIMITS.MAX_CONTENT_CHARS) {
        return { ok: false, error: `content exceeds ${LIMITS.MAX_CONTENT_CHARS} characters (distill instead of dumping raw logs)` };
      }

      const secretFound = detectSecret(`${title}\n${content}`);
      if (secretFound) {
        return { ok: false, error: `refused to store potential secret (${secretFound})` };
      }

      let sourcePath: string | null = null;
      let sourceMtimeMs: number | null = null;
      if (input.sourcePath && input.sourcePath.trim()) {
        const resolved = resolveSafeSourcePath(workspaceKey, input.sourcePath);
        if (!resolved) {
          return { ok: false, error: 'source_path must be a relative path inside the workspace' };
        }
        sourcePath = resolved.normalizedRelative;
        try {
          sourceMtimeMs = Math.floor(fs.statSync(resolved.absolutePath).mtimeMs);
        } catch {
          sourceMtimeMs = null;
        }
      }

      const tags = normalizeTags(input.tags);
      const contentHash = computeContentHash(workspaceKey, title, content);
      const nowIso = this.now().toISOString();
      const pinned = Boolean(input.pinned);

      const exactDup = this.store.findActiveByHash(workspaceKey, contentHash);
      if (exactDup) {
        this.store.updateMemoryContent(exactDup.id, {
          title,
          content,
          contentHash,
          sourcePath,
          sourceMtimeMs,
          pinned: pinned || exactDup.pinned,
          embedding: exactDup.embedding,
          embeddingModel: exactDup.embeddingModel,
          tags: tags.length > 0 ? tags : exactDup.tags,
          updatedAt: nowIso,
        });
        this.store.logEvent({ workspaceKey, eventType: 'update', memoryId: exactDup.id, createdAt: nowIso });
        return { ok: true, data: { id: exactDup.id, action: 'updated_duplicate', workspaceKey, sourceMtimeMs } };
      }

      const embedding = await this.embedder.embedPassage(`${title}\n${content}`);

      const existingSameCategory = this.store.listActiveForWorkspaces([workspaceKey], input.category);
      const nearDup = existingSameCategory.find(
        (m) => m.embeddingModel === this.embedder.modelName && cosineSimilarity(embedding, m.embedding) >= LIMITS.DEDUPE_COSINE_THRESHOLD,
      );

      if (nearDup && !input.supersedesId) {
        this.store.updateMemoryContent(nearDup.id, {
          title,
          content,
          contentHash,
          sourcePath: sourcePath ?? nearDup.sourcePath,
          sourceMtimeMs: sourcePath ? sourceMtimeMs : nearDup.sourceMtimeMs,
          pinned: pinned || nearDup.pinned,
          embedding,
          embeddingModel: this.embedder.modelName,
          tags: tags.length > 0 ? tags : nearDup.tags,
          updatedAt: nowIso,
        });
        this.store.logEvent({ workspaceKey, eventType: 'update', memoryId: nearDup.id, createdAt: nowIso });
        return { ok: true, data: { id: nearDup.id, action: 'updated_duplicate', workspaceKey, sourceMtimeMs } };
      }

      const id = randomUUID().slice(0, 12);
      this.store.insertMemory(
        {
          id,
          workspaceKey,
          category: input.category,
          title,
          content,
          contentHash,
          sourcePath,
          sourceMtimeMs,
          pinned,
          embedding,
          embeddingModel: this.embedder.modelName,
          tags,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        input.supersedesId,
      );
      this.store.logEvent({ workspaceKey, eventType: 'remember', memoryId: id, createdAt: nowIso });
      return { ok: true, data: { id, action: 'created', workspaceKey, sourceMtimeMs } };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async recall(input: RecallInput): Promise<Result<RecallOutcome>> {
    try {
      const workspaceKey = normalizeWorkspaceKey(input.workspace);
      const query = normalizeText(input.query);
      if (!query) return { ok: false, error: 'query is required' };

      const limit = Math.min(Math.max(1, input.limit ?? LIMITS.DEFAULT_RECALL_LIMIT), LIMITS.MAX_RECALL_LIMIT);
      const maxChars = Math.min(Math.max(200, input.maxChars ?? LIMITS.DEFAULT_MAX_CHARS), LIMITS.MAX_RETURNED_CHARS);
      const includeGlobal = input.includeGlobal ?? true;
      const workspaces =
        includeGlobal && workspaceKey !== LIMITS.GLOBAL_WORKSPACE
          ? [workspaceKey, LIMITS.GLOBAL_WORKSPACE]
          : [workspaceKey];

      const candidates = this.store.listActiveForWorkspaces(workspaces, input.category);
      if (candidates.length === 0) {
        const empty = formatRecallOutput([], maxChars);
        return { ok: true, data: { hits: [], formatted: empty.formatted, returnedChars: empty.returnedChars, staleCount: 0 } };
      }

      const queryEmbedding = await this.embedder.embedQuery(query);
      const safeFts = buildSafeFtsQuery(query);
      const ftsIds = safeFts ? this.store.searchFtsIds(safeFts, workspaces, 30) : [];
      const requiredTags = normalizeTags(input.tags);

      const hits = rankHybridCandidates(candidates, queryEmbedding, this.embedder.modelName, ftsIds, limit, requiredTags);
      const { formatted, returnedChars } = formatRecallOutput(hits, maxChars);
      const nowIso = this.now().toISOString();

      this.store.recordRecallHits(
        hits.map((h) => h.memory.id),
        nowIso,
      );
      this.store.logEvent({
        workspaceKey,
        eventType: 'recall',
        queryText: query,
        resultCount: hits.length,
        returnedChars,
        createdAt: nowIso,
      });

      return {
        ok: true,
        data: {
          hits,
          formatted,
          returnedChars,
          staleCount: hits.filter((h) => h.staleReason !== null).length,
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  forget(input: { id?: string; workspace?: string; staleOnly?: boolean; hard?: boolean }): Result<{ deletedCount: number; ids: string[] }> {
    try {
      const nowIso = this.now().toISOString();
      const hard = Boolean(input.hard);

      if (input.id) {
        const ownerWorkspace =
          this.store.findWorkspaceKeyById(input.id) ??
          (input.workspace ? normalizeWorkspaceKey(input.workspace) : LIMITS.GLOBAL_WORKSPACE);
        const deleted = this.store.deleteByIds([input.id], hard, nowIso);
        if (deleted > 0) {
          this.store.logEvent({
            workspaceKey: ownerWorkspace,
            eventType: 'forget',
            memoryId: input.id,
            resultCount: deleted,
            createdAt: nowIso,
          });
        }
        return { ok: true, data: { deletedCount: deleted, ids: deleted > 0 ? [input.id] : [] } };
      }

      if (input.staleOnly && input.workspace) {
        const workspaceKey = normalizeWorkspaceKey(input.workspace);
        const active = this.store.listActiveForWorkspaces([workspaceKey]);
        const staleIds = active.filter((m) => checkStaleness(m) !== null).map((m) => m.id);
        const deleted = this.store.deleteByIds(staleIds, hard, nowIso);
        if (deleted > 0) {
          this.store.logEvent({
            workspaceKey,
            eventType: 'forget',
            resultCount: deleted,
            createdAt: nowIso,
          });
        }
        return { ok: true, data: { deletedCount: deleted, ids: staleIds } };
      }

      return { ok: false, error: 'provide either id or workspace + stale_only=true' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  list(workspace: string, limit = 50): Result<Array<MemorySummary & { staleReason: string | null }>> {
    try {
      const workspaceKey = normalizeWorkspaceKey(workspace);
      const summaries = this.store.listSummaries(workspaceKey, limit);
      const enriched = summaries.map((s) => ({
        ...s,
        staleReason: checkStaleness(s),
      }));
      return { ok: true, data: enriched };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  stats(workspace: string): Result<WorkspaceStats> {
    try {
      const workspaceKey = normalizeWorkspaceKey(workspace);
      const active = this.store.listActiveForWorkspaces([workspaceKey]);
      const metrics = this.store.getWorkspaceMetrics(workspaceKey);
      const models = [...new Set(active.map((m) => m.embeddingModel))];
      return {
        ok: true,
        data: {
          workspaceKey,
          activeCount: active.length,
          pinnedCount: active.filter((m) => m.pinned).length,
          supersededCount: metrics.supersededCount,
          staleCount: active.filter((m) => checkStaleness(m) !== null).length,
          totalRecalls: metrics.totalRecalls,
          totalReturnedChars: metrics.totalReturnedChars,
          embeddingModels: models,
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  exportMarkdown(workspace: string): Result<string> {
    try {
      const workspaceKey = normalizeWorkspaceKey(workspace);
      const active = this.store.listActiveForWorkspaces([workspaceKey]);
      if (active.length === 0) return { ok: true, data: `# Vector Memory Export (${workspaceKey})\n\n_No active memories._\n` };
      const lines = [`# Vector Memory Export (${workspaceKey})`, ''];
      for (const m of active) {
        const stale = checkStaleness(m);
        const badges = [m.category, m.pinned ? 'pinned' : null, stale ? `STALE: ${stale}` : null].filter(Boolean).join(' · ');
        lines.push(`## ${m.title} (\`${m.id}\`)`);
        lines.push(`- Meta: ${badges}${m.sourcePath ? ` · \`${m.sourcePath}\`` : ''}`);
        if (m.tags.length > 0) lines.push(`- Tags: ${m.tags.join(', ')}`);
        lines.push('', m.content, '');
      }
      return { ok: true, data: lines.join('\n') };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
