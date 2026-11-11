const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
require('ts-node/register/transpile-only');
const {
  validateCodexReplanContext,
  restrictCodexReplanProposal,
  buildCodexReplanInstruction,
} = require('./codex-replan.util.ts');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron')
    return {
      app: { getPath: () => '/tmp', getVersion: () => 'test' },
      shell: { openExternal: async () => undefined },
    };
  return originalLoad.call(this, request, parent, isMain);
};
const { codexPlanningService } = require('./codex-planning.service.ts');
Module._load = originalLoad;

const replan = {
  requestId: 'replan-1',
  taskIds: ['target'],
  earliestDay: '2026-10-29',
  stagedPlans: [{ taskId: 'reserved', day: '2026-10-29' }],
};
const request = {
  mode: 'today',
  horizon: 'week',
  today: '2026-10-28',
  timeZone: 'America/Denver',
  additionalInstructions: '',
  includeEmail: false,
  tasks: ['target', 'reserved', 'other'].map((id) => ({
    id,
    title: id,
    ownership: 'local',
    notes: '',
    assigneeUsernames: [],
  })),
  projects: [],
  days: [{ date: '2026-10-28' }, { date: '2026-10-29' }],
  gitlabPortfolio: { workItems: [], epics: [], warnings: [], refreshedAt: '' },
  replan,
};
const proposal = {
  title: 'Replan',
  summary: 'Keep commitments fixed.',
  recommendations: [],
  taskUpdates: [],
  taskDeletions: [],
  suggestedTasks: [],
  warnings: [],
};

test('replan context validates bounded target IDs, real dates and staged reservations', () => {
  assert.deepEqual(validateCodexReplanContext(replan, request), replan);
  for (const bad of [
    { taskIds: ['invented'] },
    { taskIds: ['target', 'target'] },
    { earliestDay: '2026-02-30' },
    { earliestDay: '2026-10-27' },
    { stagedPlans: [{ taskId: 'invented', day: null }] },
  ])
    assert.throws(
      () => validateCodexReplanContext({ ...replan, ...bad }, request),
      /Invalid replan/,
    );
});

test('replan prompt weighs workload, remaining effort, capacity and prior decisions', () => {
  const prompt = buildCodexReplanInstruction(replan);
  for (const phrase of [
    'estimate minus tracked time',
    'pending work',
    'fixed calendar',
    'capacity',
    'buffer time',
    'staged but not yet applied',
    'Never replace these choices',
    '2026-10-29',
  ])
    assert.ok(prompt.includes(phrase));
});

test('replan output cannot change unrelated tasks, past plans, deadlines, notes or deletions', () => {
  const result = restrictCodexReplanProposal(
    {
      ...proposal,
      recommendations: [
        { taskId: 'other', scheduledDay: '2026-10-29', scheduledStart: null },
        { taskId: 'target', scheduledDay: '2026-10-28', scheduledStart: null },
        { taskId: 'target', scheduledDay: '2026-10-29', scheduledStart: '12:00' },
      ],
      taskUpdates: [
        {
          taskId: 'target',
          scheduleAction: 'unschedule',
          title: 'Changed',
          notes: 'Changed',
          deadlineDay: '2026-11-01',
          timeEstimateMinutes: 0,
          todayMembership: 'add',
        },
      ],
      taskDeletions: [{ taskId: 'target' }],
      suggestedTasks: [{ title: 'New task' }],
    },
    replan,
  );
  assert.deepEqual(result.recommendations, []);
  assert.deepEqual(result.taskDeletions, []);
  assert.deepEqual(result.suggestedTasks, []);
  assert.equal(result.taskUpdates[0].scheduleAction, 'unschedule');
  for (const field of ['title', 'notes', 'deadlineDay', 'timeEstimateMinutes'])
    assert.equal(result.taskUpdates[0][field], null);
  assert.equal(result.taskUpdates[0].todayMembership, 'keep');
});

test('temporary rescheduling uses one read-only turn and preserves the existing planning conversation', async () => {
  const service = new codexPlanningService.constructor();
  const existing = { id: 'existing', threadId: 'existing-thread' };
  service._planningSession = existing;
  const unsubscribed = [];
  const turns = [];
  service._ensureStarted = async () => undefined;
  service._waitForHiveMemory = async () => undefined;
  service._unsubscribe = async (id) => unsubscribed.push(id);
  service._request = async (method, params) => {
    if (method === 'account/read') return { account: { type: 'chatgpt' } };
    if (method === 'thread/start') {
      assert.equal(params.sandbox, 'read-only');
      return { thread: { id: 'temporary-thread' } };
    }
    if (method === 'app/installed') return { apps: [] };
    if (method === 'mcpServerStatus/list') return { data: [] };
    return {};
  };
  service._runTurn = async (...args) => {
    turns.push(args);
    return JSON.stringify(proposal);
  };
  const result = await service.createPlan(request);
  assert.equal(result.sessionId, '');
  assert.equal(turns.length, 1);
  assert.equal(service._planningSession, existing);
  assert.deepEqual(unsubscribed, ['temporary-thread']);
  assert.equal(service._activeReplanId, null);
});

test('stopping a reschedule request does not interrupt another Codex turn', async () => {
  const service = new codexPlanningService.constructor();
  const interrupted = [];
  service._isTurnActive = true;
  service._activeTurn = { threadId: 'other', turnId: 'turn' };
  service._request = async (...args) => interrupted.push(args);
  await service.cancel('replan-1');
  assert.equal(service._cancelRequested, false);
  assert.deepEqual(interrupted, []);
  service._activeReplanId = 'replan-1';
  await service.cancel('replan-1');
  assert.equal(service._cancelRequested, true);
  assert.equal(interrupted[0][0], 'turn/interrupt');
});
