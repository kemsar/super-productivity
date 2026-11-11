const test = require('node:test');
const assert = require('node:assert/strict');
const {
  agentScopesOverlap,
  assertAgentIssuesUnowned,
  getAgentLaunchCandidates,
  normalizeAgentFileScopes,
  sanitizeAgentCoordinationDecision,
  readAgentThreadId,
} = require('./codex-agent-coordination.util.js');

const worker = (id, patch = {}) => ({
  id,
  taskId: id,
  issueId: `project#${id}`,
  repositoryPath: '/repo',
  status: 'queued',
  dependsOn: [],
  fileScopes: [`src/${id}`],
  ...patch,
});
const run = (workers, patch = {}) => ({
  id: 'run',
  title: 'Primary run',
  status: 'running',
  workers,
  coordinator: { reviewedWorkerIds: [] },
  ...patch,
});

test('same task or issue cannot acquire a second coordinating run', () => {
  const first = run([worker('one')]);
  assert.throws(
    () =>
      assertAgentIssuesUnowned([{ taskId: 'other', issueId: 'PROJECT#ONE' }], [first]),
    /already belongs/,
  );
  assert.throws(
    () => assertAgentIssuesUnowned([{ taskId: 'one', issueId: 'other#1' }], [first]),
    /already belongs/,
  );
  assert.doesNotThrow(() => assertAgentIssuesUnowned(first.workers, [first], first.id));
  assert.doesNotThrow(() =>
    assertAgentIssuesUnowned(first.workers, [{ ...first, status: 'cancelled' }]),
  );
  assert.throws(
    () => assertAgentIssuesUnowned(first.workers, [{ ...first, status: 'failed' }]),
    /already belongs/,
  );
});

test('file claims allow independent work and serialize overlapping or unknown scope across runs', () => {
  const first = run([worker('one', { status: 'running', fileScopes: ['src/shared/'] })]);
  const second = run(
    [
      worker('two', { fileScopes: ['src/shared/types.ts'] }),
      worker('three', { fileScopes: ['docs/styling-guide.md'] }),
      worker('four', { fileScopes: ['docs/'] }),
    ],
    { id: 'second' },
  );
  assert.deepEqual(
    getAgentLaunchCandidates(second, [first, second], 4).map((w) => w.id),
    ['three'],
  );
  assert.equal(agentScopesOverlap(['src/a'], ['src/ab']), false);
  assert.equal(agentScopesOverlap(['*'], ['docs']), true);
  assert.deepEqual(normalizeAgentFileScopes(['./src/shared/']), ['src/shared']);
  assert.deepEqual(normalizeAgentFileScopes(['../outside']), ['*']);
  assert.deepEqual(normalizeAgentFileScopes(['.']), ['*']);
  assert.deepEqual(normalizeAgentFileScopes(undefined), ['*']);
});

test('a dependency finishing alone never authorizes its dependent worker', () => {
  const current = run([
    worker('one', { status: 'needs_review' }),
    worker('two', { dependsOn: ['project#one'] }),
  ]);
  assert.deepEqual(getAgentLaunchCandidates(current, [current], 4), []);
  current.coordinator.reviewedWorkerIds = ['one'];
  assert.deepEqual(
    getAgentLaunchCandidates(current, [current], 4).map((w) => w.id),
    ['two'],
  );
});

test('coordinator cannot bypass assignments, omit result review, or launch while paused', () => {
  const decision = {
    summary: 'Continue docs.',
    launchWorkerIds: ['two'],
    reviewedWorkerIds: ['one'],
    pauseReason: null,
  };
  assert.deepEqual(
    sanitizeAgentCoordinationDecision(decision, ['two'], ['one']),
    decision,
  );
  assert.throws(
    () =>
      sanitizeAgentCoordinationDecision(
        { ...decision, launchWorkerIds: ['foreign'] },
        ['two'],
        ['one'],
      ),
    /invalid launchWorkerIds/,
  );
  assert.throws(
    () =>
      sanitizeAgentCoordinationDecision(
        { ...decision, reviewedWorkerIds: [] },
        ['two'],
        ['one'],
      ),
    /every returned worker/,
  );
  assert.throws(
    () =>
      sanitizeAgentCoordinationDecision(
        { ...decision, pauseReason: 'Integration needed' },
        ['two'],
        ['one'],
      ),
    /paused coordinator/,
  );
  assert.throws(
    () =>
      sanitizeAgentCoordinationDecision(
        { ...decision, launchWorkerIds: [] },
        ['two'],
        ['one'],
      ),
    /authorize ready work/,
  );
});

test('coordinator identity comes only from an explicit thread-start event', () => {
  assert.equal(
    readAgentThreadId('noise\n{"type":"thread.started","thread_id":"primary-thread"}'),
    'primary-thread',
  );
  assert.equal(
    readAgentThreadId('{"type":"item.completed","thread_id":"untrusted"}'),
    null,
  );
});
