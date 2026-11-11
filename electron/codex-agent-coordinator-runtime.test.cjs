const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { readAgentThreadId } = require('./codex-agent-coordination.util.js');
const { hasSuccessfulHiveMemoryRead } = require('./codex-agent-run.util.js');

const filename = require.resolve('./codex-agent-run.service.js');
const localRequire = createRequire(filename);
const moduleStub = { exports: {} };
vm.runInNewContext(
  readFileSync(filename, 'utf8'),
  {
    exports: moduleStub.exports,
    module: moduleStub,
    require: (id) =>
      id === 'electron'
        ? { app: { getPath: () => '/tmp' } }
        : id === './codex-planning-runtime.util'
          ? { getCodexExecutableCandidates: () => [process.execPath] }
          : id === './simple-store'
            ? { loadSimpleStoreAll: async () => ({}), saveSimpleStore: async () => {} }
            : localRequire(id),
    process,
    Buffer,
    setTimeout,
    clearTimeout,
  },
  { filename },
);
const { CodexAgentRunService } = moduleStub.exports;

test('ownership inspection enumerates individual new files instead of hiding an untracked directory', async () => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'sp-worker-scope-test-'));
  try {
    execFileSync('git', ['init', '-q', directory]);
    await fs.mkdir(join(directory, 'new code'));
    await fs.writeFile(join(directory, 'new code', 'assigned.ts'), 'assigned');
    await fs.writeFile(join(directory, 'new code', 'outside.ts'), 'outside');
    const files = await new CodexAgentRunService()._getChangedFiles(directory);
    assert.deepEqual(Array.from(files).sort(), [
      'new code/assigned.ts',
      'new code/outside.ts',
    ]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const worker = (id, patch = {}) => ({
  id,
  taskId: id,
  issueId: `project#${id}`,
  repositoryPath: '/repo',
  worktreePath: `/tmp/${id}`,
  title: id,
  objective: id,
  fileScopes: [id],
  status: 'queued',
  dependsOn: [],
  changedFiles: [],
  result: null,
  error: null,
  ...patch,
});
const hiveEvent = JSON.stringify({
  type: 'item.completed',
  item: {
    type: 'mcp_tool_call',
    server: 'hive-memory',
    tool: 'memory_recall',
    status: 'completed',
    error: null,
  },
});

test('cancelling one worker in a draft plan cannot launch its remaining workers', async () => {
  const service = new CodexAgentRunService();
  const run = {
    id: 'draft',
    title: 'Draft',
    status: 'planned',
    workers: [worker('one'), worker('two')],
  };
  service._data = { runs: [run], repositories: [] };
  service._ensureLoaded = async () => {};
  service._save = async () => {};
  let scheduled = false;
  service._schedule = () => {
    scheduled = true;
  };
  await service.cancelWorker('draft', 'one');
  assert.equal(run.status, 'planned');
  assert.equal(run.workers[1].status, 'queued');
  assert.equal(scheduled, false);
});

test('one coordinator session reviews a handoff before dependent work and produces a combined report', async () => {
  const service = new CodexAgentRunService();
  const run = {
    id: 'run',
    title: 'Example',
    summary: 'Original plan',
    instructions: '',
    status: 'running',
    model: null,
    reasoningEffort: null,
    coordinator: {
      threadId: 'primary-thread',
      status: 'ready',
      summary: 'Plan',
      error: null,
      reviewedWorkerIds: [],
    },
    workers: [
      worker('one', { status: 'needs_review', result: 'Tested first change.' }),
      worker('two', { dependsOn: ['project#one'] }),
    ],
  };
  service._data = { runs: [run], repositories: [] };
  service._save = async () => {};
  service._coordinatorDirectory = async () => '/tmp';
  const calls = [];
  service._runCodex = async (args, prompt) => {
    assert.equal(args[3], 'resume');
    assert.ok(args.includes('primary-thread'));
    assert.equal(args[2], 'read-only');
    const context = JSON.parse(prompt.split('\n\n').at(-1));
    calls.push(context);
    await fs.writeFile(
      args[args.indexOf('--output-last-message') + 1],
      JSON.stringify({
        summary: context.launchableIds.length
          ? 'Dependent worker authorized.'
          : 'Results reviewed; combined validation still requires human review.',
        launchWorkerIds: context.launchableIds,
        reviewedWorkerIds: context.returnedIds,
        pauseReason: null,
      }),
    );
    return {
      exitCode: 0,
      stdout: `{"type":"thread.started","thread_id":"primary-thread"}\n${hiveEvent}`,
      stderr: '',
    };
  };
  const launched = [];
  service._executeWorker = async (_runId, workerId) => {
    launched.push(workerId);
    run.workers.find((w) => w.id === workerId).status = 'running';
  };
  await service._runScheduler('run');
  assert.deepEqual(launched, []);
  assert.ok(run.coordinator.reviewedWorkerIds.includes('one'));
  await service._runScheduler('run');
  assert.deepEqual(launched, ['two']);
  run.workers[1].status = 'needs_review';
  run.workers[1].result = 'Second isolated change tested.';
  await service._runScheduler('run');
  assert.equal(run.status, 'needs_review');
  assert.equal(run.coordinator.threadId, 'primary-thread');
  assert.ok(run.coordinator.reviewedWorkerIds.includes('two'));
  assert.equal(calls.length, 3);
  assert.match(run.coordinator.summary, /combined validation/);
  await service._runScheduler('run');
  assert.equal(
    calls.length,
    3,
    'unchanged completed runs do not spend another coordinator turn',
  );
});

test('a replacement coordinator thread is rejected rather than silently losing ownership', async () => {
  const service = new CodexAgentRunService();
  const run = {
    id: 'run',
    title: 'Example',
    workers: [],
    coordinator: { threadId: 'primary-thread', summary: '', reviewedWorkerIds: [] },
  };
  service._save = async () => {};
  service._coordinatorDirectory = async () => '/tmp';
  service._runCodex = async () => ({
    exitCode: 0,
    stdout: `{"type":"thread.started","thread_id":"another-thread"}\n${hiveEvent}`,
    stderr: '',
  });
  await assert.rejects(
    service._coordinateRun(run, [], []),
    /continuity could not be verified/,
  );
  assert.equal(run.coordinator.threadId, 'primary-thread');
});

test('long coordinator progress cannot evict its identity or successful Hive read', async () => {
  const service = new CodexAgentRunService();
  const events = `{"type":"thread.started","thread_id":"primary-thread"}\n${hiveEvent}\n`;
  const script = `process.stdout.write(${JSON.stringify(events)}); process.stdout.write('x'.repeat(250000));`;
  const result = await service._runCodex(['-e', script], '', {
    cwd: '/tmp',
    timeoutMs: 5000,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(readAgentThreadId(result.stdout), 'primary-thread');
  assert.equal(hasSuccessfulHiveMemoryRead(result.stdout), true);
});
