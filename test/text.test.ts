import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSafeFtsQuery,
  computeContentHash,
  detectSecret,
  normalizeTags,
  normalizeText,
  normalizeWorkspaceKey,
  resolveSafeSourcePath,
  truncateCodepoints,
} from '../src/text.js';

describe('text utilities', () => {
  it('normalizes NFD Vietnamese text to NFC and produces identical content hashes', () => {
    const nfc = 'Nguyễn Văn A — kiến trúc';
    const nfd = nfc.normalize('NFD');
    assert.notEqual(nfc, nfd);
    assert.equal(normalizeText(nfd), nfc);
    assert.equal(
      computeContentHash('/repo', nfc, 'body'),
      computeContentHash('/repo', nfd, 'body'),
    );
  });

  it('truncates accented characters and surrogate-pair emoji without splitting codepoints', () => {
    const sample = '🔐 Việt Nam 🚀 test';
    const cut = truncateCodepoints(sample, 8);
    assert.equal([...cut].length, 8);
    assert.ok(!cut.includes('\uFFFD'));
    assert.ok(cut.endsWith('…'));
  });

  it('detects common secret patterns and permits normal technical text', () => {
    assert.equal(detectSecret('-----BEGIN RSA PRIVATE KEY-----\nMIIE...'), 'PEM private key');
    assert.equal(detectSecret('Use key sk-proj-abcdefghijklmnopqrstuvwxyz123456'), 'OpenAI/Anthropic API key');
    assert.equal(detectSecret('token ghp_abcdefghijklmnopqrstuvwxyz123456'), 'GitHub token');
    assert.equal(detectSecret('AWS AKIAIOSFODNN7EXAMPLE here'), 'AWS access key');
    assert.equal(detectSecret('Use JWT bearer auth via HttpOnly cookie with 15m TTL'), null);
  });

  it('normalizes workspace keys consistently across trailing slashes and global scope', () => {
    assert.equal(normalizeWorkspaceKey('global'), 'global');
    assert.equal(normalizeWorkspaceKey('  GLOBAL  '), 'global');
    const base = normalizeWorkspaceKey('sample-workspace');
    const withTrailing = normalizeWorkspaceKey('sample-workspace/');
    assert.equal(base, withTrailing);
    assert.ok(!base.includes('\\'));
  });

  it('sanitizes code punctuation for FTS5 MATCH queries', () => {
    assert.equal(buildSafeFtsQuery('src/auth/jwt.ts: foo-bar()'), '"src" OR "auth" OR "jwt" OR "ts" OR "foo" OR "bar"');
    assert.equal(buildSafeFtsQuery('--- !!! :::'), null);
  });

  it('blocks path traversal outside the workspace root', () => {
    const root = process.platform === 'win32' ? 'd:/work/project' : '/work/project';
    assert.equal(resolveSafeSourcePath(root, '../secrets.env'), null);
    assert.equal(resolveSafeSourcePath('global', 'README.md'), null);
    const ok = resolveSafeSourcePath(root, 'src/auth/jwt.ts');
    assert.ok(ok !== null);
    assert.equal(ok.normalizedRelative, 'src/auth/jwt.ts');
  });

  it('deduplicates and lowercases tags with cap', () => {
    assert.deepEqual(normalizeTags(['Auth', 'auth', '  JWT ', '']), ['auth', 'jwt']);
  });
});
