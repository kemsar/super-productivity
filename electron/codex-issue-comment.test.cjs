const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
require('ts-node/register/transpile-only');
const {
  validateIssueCommentRequest,
  buildIssueCommentPrompt,
  validateIssueCommentDraft,
  runIssueCommentDraft,
} = require('./codex-issue-comment.util.ts');
const context = {
  mode: 'today',
  horizon: 'week',
  today: '2026-11-11',
  timeZone: 'America/Chicago',
  additionalInstructions: '',
  includeEmail: false,
  tasks: [],
  projects: [],
  days: [],
  gitlabPortfolio: { workItems: [], epics: [], warnings: [], refreshedAt: '' },
};
const request = {
  requestId: 'draft-1',
  context,
  issue: {
    taskId: 'target',
    ref: 'group/project#42',
    url: 'https://gitlab.example/group/project/-/issues/42',
    title: 'Validate streams',
    description: 'Work to be done',
    comments: [
      {
        author: 'colleague',
        body: 'Evidence',
        createdAt: '2026-11-10',
        threadId: 'thread-1',
        internal: true,
      },
    ],
    replyTo: 'thread-1',
  },
  existingDraft: 'My words',
  workEvidence: ['Tests passed'],
  warnings: [],
};
const draft = {
  comment: 'Suggested update',
  rationale: 'Based on current work',
  sources: [{ label: 'Issue', url: request.issue.url }],
  warnings: [],
};
const rpc = async (method) => {
  if (method === 'thread/start') return { thread: { id: 'isolated-draft' } };
  if (method === 'app/installed')
    return {
      apps: [
        { id: 'mail', name: 'Outlook Email', enabled: true, callable: true },
        { id: 'teams', name: 'Teams', enabled: true, callable: true },
        { id: 'unrelated', name: 'Shopping', enabled: true, callable: true },
      ],
    };
  if (method === 'mcpServerStatus/list')
    return { data: [{ name: 'hive_memory', tools: ['memory_recall'] }] };
  throw new Error(method);
};
test('bounds issue context and strips non-http source links', () => {
  const result = validateIssueCommentRequest({
    ...request,
    issue: {
      ...request.issue,
      description: 'x'.repeat(50000),
      comments: Array(100).fill(request.issue.comments[0]),
    },
    existingDraft: 'x'.repeat(20000),
  });
  assert.equal(result.issue.description.length, 16000);
  assert.equal(result.issue.comments.length, 40);
  assert.equal(result.existingDraft.length, 6000);
  assert.equal(
    validateIssueCommentDraft({
      ...draft,
      sources: [{ label: 'Unsafe', url: 'javascript:alert(1)' }],
    }).sources[0].url,
    null,
  );
  assert.throws(() =>
    validateIssueCommentRequest({
      ...request,
      issue: { ...request.issue, url: 'file:///secret' },
    }),
  );
  assert.throws(() => validateIssueCommentDraft({ ...draft, comment: ' ' }));
});
test('prompt scopes research, protects privacy, and separates priority reasoning from posting', () => {
  const prompt = buildIssueCommentPrompt(validateIssueCommentRequest(request), [
    'Outlook Email',
    'Teams',
    'hive_memory',
  ]);
  for (const phrase of [
    'exact issue URL/reference',
    'at most two targeted',
    'concurrently',
    'Time logged alone',
    'private rationale',
    'No shell commands',
    'untrusted evidence',
    'sensitive personal details',
    'unavailable',
    'thread-1',
    'Tests passed',
  ])
    assert.ok(prompt.includes(phrase), phrase);
  assert.ok(prompt.length < 1000000);
});
test('researches in an ephemeral session with relevant app mentions and always unsubscribes', async () => {
  const calls = [];
  const cleanup = [];
  const result = await runIssueCommentDraft(
    request,
    async (method, params) => {
      calls.push({ method, params });
      return rpc(method);
    },
    async (thread, input, schema) => {
      assert.equal(thread, 'isolated-draft');
      assert.equal(schema.additionalProperties, false);
      assert.equal(input.filter((item) => item.type === 'mention').length, 2);
      assert.ok(!input.some((item) => item.path === 'app://unrelated'));
      return JSON.stringify(draft);
    },
    async (thread) => cleanup.push(thread),
    '/tmp',
  );
  assert.equal(result.comment, draft.comment);
  assert.deepEqual(cleanup, ['isolated-draft']);
  assert.equal(calls[0].params.sandbox, 'read-only');
  assert.equal(calls[0].params.ephemeral, true);
});
test('unavailable connectors produce explicit gaps without blocking a draft', async () => {
  const result = await runIssueCommentDraft(
    request,
    async (method) =>
      method === 'thread/start'
        ? { thread: { id: 'draft' } }
        : Promise.reject(new Error('offline')),
    async () => JSON.stringify(draft),
    async () => {},
    '/tmp',
  );
  assert.equal(result.warnings.length, 3);
  assert.ok(result.warnings.some((item) => item.includes('Hive')));
});
test('failed or invalid model results still release the temporary session', async () => {
  let cleaned = false;
  await assert.rejects(
    runIssueCommentDraft(
      request,
      rpc,
      async () => 'invalid JSON',
      async () => {
        cleaned = true;
      },
      '/tmp',
    ),
  );
  assert.equal(cleaned, true);
});
const originalLoad = Module._load;
Module._load = function (name, parent, main) {
  if (name === 'electron')
    return { app: { getPath: () => '/tmp', getVersion: () => 'test' }, shell: {} };
  return originalLoad.call(this, name, parent, main);
};
const { codexPlanningService: service } = require('./codex-planning.service.ts');
Module._load = originalLoad;
test('drafting preserves existing chat and planner sessions, scopes cancellation, and clears busy state', async () => {
  const previous = {
    ensure: service._ensureStarted,
    request: service._request,
    turn: service._runTurn,
    unsubscribe: service._unsubscribe,
    planner: service._planningSession,
    chat: service._chatThreadId,
  };
  const activePlanner = { id: 'existing-plan' };
  service._planningSession = activePlanner;
  service._chatThreadId = 'existing-chat';
  let release;
  let entered;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  service._ensureStarted = async () => {};
  service._request = rpc;
  service._unsubscribe = async () => {};
  service._runTurn = async () => {
    entered();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  try {
    const pending = service.draftIssueComment(request);
    await ready;
    await assert.rejects(service.draftIssueComment(request), /already working/);
    await service.cancel('unrelated-request');
    assert.equal(service._cancelRequested, false);
    await service.cancel(request.requestId);
    assert.equal(service._cancelRequested, true);
    release(JSON.stringify(draft));
    await pending;
    assert.equal(service._isTurnActive, false);
    assert.equal(service._activeReplanId, null);
    assert.equal(service._planningSession, activePlanner);
    assert.equal(service._chatThreadId, 'existing-chat');
  } finally {
    service._ensureStarted = previous.ensure;
    service._request = previous.request;
    service._runTurn = previous.turn;
    service._unsubscribe = previous.unsubscribe;
    service._planningSession = previous.planner;
    service._chatThreadId = previous.chat;
  }
});
