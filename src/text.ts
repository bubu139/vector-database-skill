import { createHash } from 'node:crypto';
import path from 'node:path';
import { LIMITS } from './types.js';

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'PEM private key', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'OpenAI/Anthropic API key', regex: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { label: 'GitHub token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: 'JWT token', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: 'credential assignment', regex: /\b(?:password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*['"]?[^\s'"]{16,}['"]?/i },
];

export function normalizeText(input: string): string {
  return input.normalize('NFC').trim();
}

export function codepointLength(input: string): number {
  return [...input].length;
}

export function truncateCodepoints(input: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const points = [...input];
  if (points.length <= maxChars) return input;
  if (maxChars <= 1) return points.slice(0, maxChars).join('');
  return `${points.slice(0, maxChars - 1).join('')}…`;
}

export function detectSecret(input: string): string | null {
  for (const { label, regex } of SECRET_PATTERNS) {
    if (regex.test(input)) return label;
  }
  return null;
}

export function normalizeWorkspaceKey(workspace: string): string {
  const cleaned = normalizeText(workspace);
  if (!cleaned || cleaned.toLowerCase() === LIMITS.GLOBAL_WORKSPACE) {
    return LIMITS.GLOBAL_WORKSPACE;
  }
  const resolved = path.resolve(cleaned).replace(/\\/g, '/');
  const trimmed = resolved.length > 1 && resolved.endsWith('/') && !/^[A-Za-z]:\/$/.test(resolved)
    ? resolved.slice(0, -1)
    : resolved;
  if (/^[A-Za-z]:\//.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

export function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!tags || tags.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = truncateCodepoints(normalizeText(raw).toLowerCase(), LIMITS.MAX_TAG_CHARS);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= LIMITS.MAX_TAGS) break;
  }
  return out;
}

export function computeContentHash(workspaceKey: string, title: string, content: string): string {
  return createHash('sha256')
    .update(`${workspaceKey}\0${normalizeText(title)}\0${normalizeText(content)}`, 'utf8')
    .digest('hex');
}

export function buildSafeFtsQuery(rawQuery: string): string | null {
  const normalized = normalizeText(rawQuery);
  const tokens = normalized.match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return null;
  const unique = [...new Set(tokens.slice(0, 12))];
  return unique.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');
}

export function resolveSafeSourcePath(workspaceRoot: string, sourcePath: string): { normalizedRelative: string; absolutePath: string } | null {
  if (workspaceRoot === LIMITS.GLOBAL_WORKSPACE) return null;
  const trimmed = normalizeText(sourcePath);
  if (!trimmed) return null;
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedTarget = path.resolve(resolvedRoot, trimmed);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return {
    normalizedRelative: relative.replace(/\\/g, '/'),
    absolutePath: resolvedTarget,
  };
}
