import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-files-cli-'));
  writeFileSync(path.join(cwd, 'README.md'), '# CLI files\n');
  writeFileSync(path.join(cwd, 'app.js'), 'export const value = 1;\n');
  writeFileSync(path.join(cwd, 'edit.txt'), 'export const value = 2;\n');
  return { cwd, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

function io() {
  let stdout = '';
  let stderr = '';
  return {
    stdout: { write: (value) => { stdout += value; } },
    stderr: { write: (value) => { stderr += value; } },
    get output() { return stdout; },
    get errors() { return stderr; },
  };
}

test('CLI files list/read/preview/save use the guarded workspace file services', async () => {
  const f = fixture();
  try {
    const listIo = io();
    assert.equal(await main(['files', 'list', '--json'], { cwd: f.cwd, ...listIo }), 0);
    const listing = JSON.parse(listIo.output);
    assert.ok(listing.files.some((entry) => entry.path === 'README.md'));
    assert.ok(listing.files.some((entry) => entry.path === 'app.js'));

    const readIo = io();
    assert.equal(await main(['files', 'read', 'app.js', '--json'], { cwd: f.cwd, ...readIo }), 0);
    const opened = JSON.parse(readIo.output);
    assert.equal(opened.content, 'export const value = 1;\n');
    assert.equal(opened.sha256, createHash('sha256').update(opened.content).digest('hex'));

    const previewIo = io();
    assert.equal(await main(['files', 'preview', 'app.js', '--content-file', 'edit.txt', '--json'], {
      cwd: f.cwd, ...previewIo,
    }), 0);
    const preview = JSON.parse(previewIo.output);
    assert.ok(preview.diff.includes('+export const value = 2;'));
    assert.equal(readFileSync(path.join(f.cwd, 'app.js'), 'utf8'), opened.content);

    const deniedIo = io();
    assert.equal(await main(['files', 'write', 'app.js', '--content-file', 'edit.txt',
      '--expected-sha', opened.sha256], { cwd: f.cwd, ...deniedIo }), 2);
    assert.match(deniedIo.errors, /pass --expected-sha HASH --apply/);

    const saveIo = io();
    assert.equal(await main(['files', 'write', 'app.js', '--content-file', 'edit.txt',
      '--expected-sha', opened.sha256, '--apply', '--json'], { cwd: f.cwd, ...saveIo }), 0);
    const saved = JSON.parse(saveIo.output);
    assert.equal(saved.saved, true);
    assert.equal(readFileSync(path.join(f.cwd, 'app.js'), 'utf8'), 'export const value = 2;\n');

    const staleIo = io();
    assert.equal(await main(['files', 'write', 'app.js', '--content-file', 'edit.txt',
      '--expected-sha', opened.sha256, '--apply'], { cwd: f.cwd, ...staleIo }), 2);
    assert.match(staleIo.errors, /changed after it was opened/i);
  } finally {
    f.cleanup();
  }
});

test('CLI workspace file commands refuse paths outside the project', async () => {
  const f = fixture();
  try {
    const result = io();
    assert.equal(await main(['files', 'read', '../outside.txt'], { cwd: f.cwd, ...result }), 2);
    assert.match(result.errors, /escapes|traversal/i);
  } finally {
    f.cleanup();
  }
});
