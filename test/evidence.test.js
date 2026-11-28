import test from 'node:test';
import assert from 'node:assert/strict';
import {
  constants,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEvidence, pruneEvidence, readEvidence } from '../src/evidence.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-evidence-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function event(id) {
  return { id, type: 'test-event', timestamp: new Date().toISOString(), status: 'ok' };
}

test('append and read preserve structured event order', () => {
  const f = fixture();
  try {
    appendEvidence(f.root, event('one'));
    appendEvidence(f.root, event('two'));
    assert.deepEqual(readEvidence(f.root).map((item) => item.id), ['one', 'two']);
  } finally { f.cleanup(); }
});

test('configured retention keeps only the newest records during append', () => {
  const f = fixture();
  try {
    for (let index = 0; index < 8; index += 1) {
      appendEvidence(f.root, event(String(index)), { maxRecords: 3 });
    }
    assert.deepEqual(readEvidence(f.root).map((item) => item.id), ['5', '6', '7']);
  } finally { f.cleanup(); }
});

test('explicit pruning reports removed and retained counts', () => {
  const f = fixture();
  try {
    for (let index = 0; index < 6; index += 1) appendEvidence(f.root, event(String(index)));
    assert.deepEqual(pruneEvidence(f.root, 2), {
      removed: 4,
      retained: 2,
      total: 6,
      file: path.join('.forge', 'events.jsonl'),
    });
    assert.deepEqual(readEvidence(f.root).map((item) => item.id), ['4', '5']);
  } finally { f.cleanup(); }
});

test('invalid retention bounds and malformed records are rejected', () => {
  const f = fixture();
  try {
    assert.throws(() => appendEvidence(f.root, event('bad'), { maxRecords: 0 }), /maxRecords/);
    assert.throws(() => pruneEvidence(f.root, 0), /--keep/);
    mkdirSync(path.join(f.root, '.forge'), { recursive: true });
    writeFileSync(path.join(f.root, '.forge', 'events.jsonl'), '{"id":"missing-type"}\n');
    assert.throws(() => readEvidence(f.root), /invalid JSON or an invalid event/);
  } finally { f.cleanup(); }
});

test('evidence lock prevents concurrent writers from pruning another writer', () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, '.forge'), { recursive: true });
    writeFileSync(path.join(f.root, '.forge', '.events.lock'), '');
    assert.throws(() => appendEvidence(f.root, event('locked')), /another FORGE process/);
  } finally { f.cleanup(); }
});

test('symbolic-link evidence is rejected where O_NOFOLLOW is supported', (context) => {
  if (!constants.O_NOFOLLOW) return context.skip('O_NOFOLLOW is unavailable on this platform');
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'outside.jsonl'), '');
    mkdirSync(path.join(f.root, '.forge'), { recursive: true });
    symlinkSync(path.join(f.root, 'outside.jsonl'), path.join(f.root, '.forge', 'events.jsonl'));
    assert.throws(() => readEvidence(f.root), /must not be a symbolic link/);
  } finally { f.cleanup(); }
});
