import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-ai-cli-'));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (chunk) => { out.value += String(chunk); } },
    stderr: { write: (chunk) => { err.value += String(chunk); } },
  };
  return { cwd, out, err, io, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

function localOllamaFetch() {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(options.body);
    const response = body.prompt.includes('first') ? 'RESULT_ONE'
      : body.prompt.includes('second') ? 'RESULT_TWO' : 'LOCAL_INFERENCE_REPLY';
    return new Response(JSON.stringify({
      response,
      total_duration: 10_000_000,
      load_duration: 2_000_000,
      prompt_eval_count: 4,
      eval_count: 2,
      eval_duration: 4_000_000,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

test('forge ai infer runs a bounded loopback request and emits machine-readable telemetry', async () => {
  const f = fixture();
  const local = localOllamaFetch();
  try {
    const code = await main([
      'ai', 'infer', '--model', 'qwen2.5-coder:7b',
      '--prompt', 'Reply with a short local status.',
      '--system', 'Be concise.',
      '--temperature', '0.2',
      '--top-p', '0.8',
      '--max-tokens', '48',
      '--timeout', '30',
      '--json',
    ], { cwd: f.cwd, ...f.io, fetch: local.fetch });
    assert.equal(code, 0);
    const result = JSON.parse(f.out.value);
    assert.equal(result.response, 'LOCAL_INFERENCE_REPLY');
    assert.equal(result.localOnly, true);
    assert.equal(result.metrics.promptTokens, 4);
    assert.equal(local.calls.length, 2);
    assert.equal(local.calls[1].options.redirect, 'error');
    const request = JSON.parse(local.calls[1].options.body);
    assert.equal(request.system, 'Be concise.');
    assert.deepEqual(request.options, { temperature: 0.2, top_p: 0.8, num_predict: 48 });
  } finally { f.cleanup(); }
});

test('forge ai evaluate reads a JSON dataset and returns the benchmark quality-gate exit code', async () => {
  const f = fixture();
  const local = localOllamaFetch();
  try {
    writeFileSync(path.join(f.cwd, 'cases.json'), JSON.stringify([
      { id: 'one', prompt: 'first case', expected: 'RESULT_ONE', match: 'exact' },
      { id: 'two', prompt: 'second case', expected: 'RESULT_TWO', match: 'exact' },
    ]));
    const code = await main([
      'ai', 'evaluate', '--model', 'qwen2.5-coder:7b',
      '--cases', 'cases.json',
      '--minimum-score', '100',
      '--concurrency', '2',
      '--timeout', '30',
      '--json',
    ], { cwd: f.cwd, ...f.io, fetch: local.fetch });
    assert.equal(code, 0);
    const evaluation = JSON.parse(f.out.value);
    assert.equal(evaluation.score, 100);
    assert.equal(evaluation.qualityGate, true);
    assert.deepEqual(evaluation.cases.map((item) => item.status), ['passed', 'passed']);
    assert.equal(local.calls.length, 3);
  } finally { f.cleanup(); }
});

test('forge ai evaluate fails the CLI quality gate when the benchmark threshold is not met', async () => {
  const f = fixture();
  const local = localOllamaFetch();
  try {
    writeFileSync(path.join(f.cwd, 'cases.json'), JSON.stringify([
      { id: 'incorrect', prompt: 'first case', expected: 'NOT_THE_ANSWER', match: 'exact' },
    ]));
    const code = await main([
      'ai', 'evaluate', '--model', 'qwen2.5-coder:7b',
      '--cases', 'cases.json',
      '--minimum-score', '100',
      '--json',
    ], { cwd: f.cwd, ...f.io, fetch: local.fetch });
    assert.equal(code, 1);
    const evaluation = JSON.parse(f.out.value);
    assert.equal(evaluation.score, 0);
    assert.equal(evaluation.qualityGate, false);
  } finally { f.cleanup(); }
});

test('forge ai inference validates required prompt and bounded generation options', async () => {
  const f = fixture();
  const local = localOllamaFetch();
  try {
    assert.equal(await main([
      'ai', 'infer', '--model', 'qwen2.5-coder:7b', '--prompt', 'hello', '--temperature', '3',
    ], { cwd: f.cwd, ...f.io, fetch: local.fetch }), 2);
    assert.match(f.err.value, /temperature must be between 0 and 2/);
    f.err.value = '';
    assert.equal(await main([
      'ai', 'infer', '--model', 'qwen2.5-coder:7b',
    ], { cwd: f.cwd, ...f.io, fetch: local.fetch }), 2);
    assert.match(f.err.value, /--prompt must contain/);
  } finally { f.cleanup(); }
});
