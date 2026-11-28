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
import { reserveWebhookDelivery } from '../src/replay.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-replay-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('replay reservations accept a first delivery and reject its duplicate', () => {
  const f = fixture();
  try {
    const first = reserveWebhookDelivery(f.root, 'timestamp:signature', 2000, 1000);
    const second = reserveWebhookDelivery(f.root, 'timestamp:signature', 2000, 1000);
    assert.deepEqual(first, { accepted: true, reason: 'first-delivery' });
    assert.deepEqual(second, { accepted: false, reason: 'replay' });
  } finally { f.cleanup(); }
});

test('expired reservations are purged before a new delivery is accepted', () => {
  const f = fixture();
  try {
    reserveWebhookDelivery(f.root, 'reusable-key', 1500, 1000);
    assert.deepEqual(reserveWebhookDelivery(f.root, 'reusable-key', 3000, 2000), {
      accepted: true, reason: 'first-delivery',
    });
  } finally { f.cleanup(); }
});

test('replay cache lock contention fails closed', () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, '.forge'), { recursive: true });
    writeFileSync(path.join(f.root, '.forge', '.webhook-replays.lock'), '');
    assert.throws(() => reserveWebhookDelivery(f.root, 'locked-key', 2000, 1000), /another FORGE process/);
  } finally { f.cleanup(); }
});

test('symbolic-link replay caches are rejected where O_NOFOLLOW is supported', (context) => {
  if (!constants.O_NOFOLLOW) return context.skip('O_NOFOLLOW is unavailable on this platform');
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'external.json'), JSON.stringify({ version: 1, entries: [] }));
    mkdirSync(path.join(f.root, '.forge'), { recursive: true });
    symlinkSync(path.join(f.root, 'external.json'), path.join(f.root, '.forge', 'webhook-replays.json'));
    assert.throws(() => reserveWebhookDelivery(f.root, 'linked-key', 2000, 1000), /must not be a symbolic link/);
  } finally { f.cleanup(); }
});

test('corrupt replay caches fail closed rather than silently accepting a delivery', () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, '.forge'), { recursive: true });
    writeFileSync(path.join(f.root, '.forge', 'webhook-replays.json'), '{not json');
    assert.throws(() => reserveWebhookDelivery(f.root, 'corrupt-key', 2000, 1000), /JSON/);
  } finally { f.cleanup(); }
});
