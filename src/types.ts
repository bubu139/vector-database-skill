export const MEMORY_CATEGORIES = [
  'decision',
  'convention',
  'architecture',
  'gotcha',
  'summary',
  'preference',
] as const;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export type MemoryStatus = 'active' | 'superseded' | 'deleted';

export type MemoryEventType = 'remember' | 'recall' | 'forget' | 'update' | 'session_inject';

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export const LIMITS = {
  MAX_TITLE_CHARS: 200,
  MAX_CONTENT_CHARS: 2000,
  MAX_TAGS: 12,
  MAX_TAG_CHARS: 48,
  DEFAULT_RECALL_LIMIT: 5,
  MAX_RECALL_LIMIT: 10,
  DEFAULT_MAX_CHARS: 2400,
  MAX_RETURNED_CHARS: 8000,
  DEDUPE_COSINE_THRESHOLD: 0.92,
  RRF_K: 60,
  VECTOR_WEIGHT: 1.0,
  FTS_WEIGHT: 0.85,
  SESSION_START_TITLES: 5,
  DEFAULT_MODEL: 'Xenova/multilingual-e5-small',
  GLOBAL_WORKSPACE: 'global',
} as const;

export interface MemoryRecord {
  id: string;
  workspaceKey: string;
  category: MemoryCategory;
  title: string;
  content: string;
  contentHash: string;
  sourcePath: string | null;
  sourceMtimeMs: number | null;
  pinned: boolean;
  status: MemoryStatus;
  supersededBy: string | null;
  embedding: Float32Array;
  embeddingModel: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  lastRecalledAt: string | null;
  recallCount: number;
}

export interface MemorySummary {
  id: string;
  workspaceKey: string;
  category: MemoryCategory;
  title: string;
  pinned: boolean;
  sourcePath: string | null;
  sourceMtimeMs: number | null;
  updatedAt: string;
  recallCount: number;
  tags: string[];
}

export interface RememberInput {
  workspace: string;
  title: string;
  content: string;
  category: MemoryCategory;
  tags?: string[];
  sourcePath?: string;
  pinned?: boolean;
  supersedesId?: string;
}

export interface RememberOutcome {
  id: string;
  action: 'created' | 'updated_duplicate';
  workspaceKey: string;
  sourceMtimeMs: number | null;
}

export interface RecallInput {
  workspace: string;
  query: string;
  limit?: number;
  maxChars?: number;
  category?: MemoryCategory;
  tags?: string[];
  includeGlobal?: boolean;
}

export interface RecallHit {
  memory: MemoryRecord;
  score: number;
  vectorScore: number;
  ftsRank: number | null;
  staleReason: string | null;
}

export interface RecallOutcome {
  hits: RecallHit[];
  formatted: string;
  returnedChars: number;
  staleCount: number;
}

export interface WorkspaceStats {
  workspaceKey: string;
  activeCount: number;
  pinnedCount: number;
  supersededCount: number;
  staleCount: number;
  totalRecalls: number;
  totalReturnedChars: number;
  embeddingModels: string[];
}

export interface Embedder {
  readonly modelName: string;
  embedPassage(text: string): Promise<Float32Array>;
  embedQuery(text: string): Promise<Float32Array>;
}
