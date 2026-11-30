import test from 'node:test';
import assert from 'node:assert/strict';
import { getLocalAiStatus } from '../src/gui.js';
import { draftLocalExecutionPlan } from '../src/ai.js';

test('local Ollama health probe discovers bounded model metadata without following redirects', async () => {
  let requestedUrl = '';
  let requestOptions;
  const models = Array.from({ length: 105 }, (_, index) => ({
    name: 'model-' + index,
    size: index + 1,
  }));
  models.splice(3, 0, null, { name: 42 }, { name: 'bad-size', size: -1 });
  const result = await getLocalAiStatus(async (url, options) => {
    requestedUrl = url;
    requestOptions = options;
    return { ok: true, json: async () => ({ models }) };
  });
  assert.equal(requestedUrl, 'http://127.0.0.1:11434/api/tags');
  assert.equal(requestOptions.redirect, 'error');
  assert.equal(requestOptions.method, 'GET');
  assert.equal(result.provider, 'ollama');
  assert.equal(result.status, 'online');
  assert.equal(result.endpoint, 'http://127.0.0.1:11434');
  assert.equal(result.models.length, 100);
  assert.deepEqual(result.models[0], { name: 'model-0', size: 1 });
  assert.deepEqual(result.models.find((item) => item.name === 'bad-size'), { name: 'bad-size', size: null });
});

test('local Ollama health probe fails closed on HTTP errors and unavailable providers', async () => {
  await assert.rejects(
    getLocalAiStatus(async () => ({ ok: false, status: 503 })),
    /Local Ollama returned HTTP 503/
  );
  await assert.rejects(
    getLocalAiStatus(async () => { throw new Error('connection refused'); }),
    /connection refused/
  );
});

const trustedChecks = [
  { name: 'node:test', adapter: 'node', command: 'npm', args: ['test'] },
  { name: 'node:lint', adapter: 'node', command: 'npm', args: ['run', 'lint'] },
];

function modelResponse(value) {
  return { ok: true, json: async () => ({ response: JSON.stringify(value) }) };
}

test('local plan drafting sends a minimal catalog and maps approved names to trusted commands', async () => {
  let requestUrl = '';
  let requestOptions;
  const draft = await draftLocalExecutionPlan({
    fetchImplementation: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return modelResponse({
        selectedChecks: ['node:test'],
        rationale: 'Run the fast Node test suite for the requested validation.',
        riskNotes: ['The test command may execute project-defined scripts.'],
      });
    },
    model: 'qwen2.5-coder:7b',
    goal: 'Run tests, but do not lint.',
    profile: 'quick',
    checks: trustedChecks,
  });
  assert.equal(requestUrl, 'http://127.0.0.1:11434/api/generate');
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.redirect, 'error');
  const body = JSON.parse(requestOptions.body);
  assert.equal(body.format, 'json');
  assert.equal(body.stream, false);
  assert.equal(body.options.temperature, 0.1);
  assert.match(body.prompt, /Run tests, but do not lint/);
  assert.match(body.prompt, /"name":"node:test"/);
  assert.doesNotMatch(body.prompt, /"command":"npm"/);
  assert.deepEqual(draft.selectedChecks, [{
    name: 'node:test', adapter: 'node', command: 'npm', args: ['test'],
  }]);
  assert.equal(draft.executed, false);
  assert.equal(draft.approvalRequired, true);
  assert.equal(draft.localOnly, true);
  assert.equal(draft.profile, 'quick');
});

test('local plan drafting rejects invented checks, duplicates and malformed model output', async () => {
  for (const proposal of [
    { selectedChecks: ['node:deploy'], rationale: 'Invented check.', riskNotes: [] },
    { selectedChecks: ['node:test', 'node:test'], rationale: 'Duplicate.', riskNotes: [] },
    { selectedChecks: [], rationale: 'Empty.', riskNotes: [] },
    { selectedChecks: ['node:test'], rationale: 'Missing riskNotes.' },
  ]) {
    await assert.rejects(
      draftLocalExecutionPlan({
        fetchImplementation: async () => modelResponse(proposal),
        model: 'qwen2.5-coder:7b',
        goal: 'Run tests',
        checks: trustedChecks,
      }),
      /check|schema|riskNotes/i
    );
  }
  await assert.rejects(
    draftLocalExecutionPlan({
      fetchImplementation: async () => ({ ok: true, json: async () => ({ response: 'not-json' }) }),
      model: 'qwen2.5-coder:7b',
      goal: 'Run tests',
      checks: trustedChecks,
    }),
    /valid JSON/
  );
});

test('local plan drafting validates inputs and fails closed when Ollama is unavailable', async () => {
  await assert.rejects(draftLocalExecutionPlan({ model: 'bad model', goal: 'x', checks: trustedChecks }), /model name/);
  await assert.rejects(draftLocalExecutionPlan({ model: 'qwen', goal: '', checks: trustedChecks }), /goal must contain/);
  await assert.rejects(draftLocalExecutionPlan({ model: 'qwen', goal: 'x', checks: [] }), /trusted execution catalog/);
  await assert.rejects(
    draftLocalExecutionPlan({
      fetchImplementation: async () => ({ ok: false, status: 503 }),
      model: 'qwen2.5-coder:7b',
      goal: 'Run tests',
      checks: trustedChecks,
    }),
    /HTTP 503/
  );
});
