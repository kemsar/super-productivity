const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const fs = require('node:fs');

require('ts-node/register/transpile-only');

const modPath = path.resolve(__dirname, 'codex-planning.service.ts');
const originalModuleLoad = Module._load;

Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: () => '/tmp', getVersion: () => 'test' },
      shell: { openExternal: async () => undefined },
    };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const {
  CHAT_TURN_TIMEOUT_MS,
  codexPlanningService,
  validateCodexPlanningFeedbackRequest,
  validateCodexPlanningProposal,
  validateCodexPlanningRequest,
} = require(modPath);

test('workspace chat allows long-running connected-app reviews to finish', () => {
  assert.equal(CHAT_TURN_TIMEOUT_MS, 8 * 60_000);
});

test('planning responds to server requests instead of leaving tools waiting forever', () => {
  const sent = [];
  const originalSend = codexPlanningService._send;
  codexPlanningService._send = (message) => sent.push(message);
  try {
    codexPlanningService._handleLine(
      JSON.stringify({
        id: 'approval-1',
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'thread-1', turnId: 'turn-1' },
      }),
    );
    assert.deepEqual(sent, [{ id: 'approval-1', result: { decision: 'decline' } }]);
  } finally {
    codexPlanningService._send = originalSend;
  }
});
const {
  buildCodexChatPrompt,
  buildCodexChatResponseSchema,
  codexPlanningModelFallbacks,
  buildCodexTurnOverrides,
  buildGeneralChatPrompt,
  buildCodexPlanningInput,
  compactLocalContext,
  findConnectedAppByName,
  hasHiveMemoryServer,
  parseMcpServers,
  sanitizeCodexChatLocalContext,
  sanitizeCodexChatOptions,
  unavailableCodexModelFromError,
  validateCodexChatSettings,
} = require(path.resolve(__dirname, 'codex-chat.util.ts'));

const request = validateCodexPlanningRequest({
  mode: 'planner',
  horizon: 'week',
  today: '2026-09-21',
  timeZone: 'America/Chicago',
  additionalInstructions: '',
  includeEmail: false,
  tasks: [
    {
      id: 'task-1',
      title: 'Important task',
      projectTitle: 'Project',
      timeEstimateMinutes: 60,
      timeSpentMinutes: 0,
      dueDay: null,
      dueWithTime: null,
      deadlineDay: null,
      deadlineWithTime: null,
      issueType: 'GITLAB',
      issueId: '1',
      issueState: 'opened',
      issueStatus: 'In progress',
      issuePoints: 3,
      assigneeUsernames: ['kevin'],
      ownership: 'mine',
      notes: '',
      isOnToday: true,
    },
    {
      id: 'task-2',
      title: 'Coworker task',
      projectTitle: 'Project',
      timeEstimateMinutes: 60,
      timeSpentMinutes: 0,
      dueDay: null,
      dueWithTime: null,
      deadlineDay: null,
      deadlineWithTime: null,
      issueType: 'GITLAB',
      issueId: '2',
      issueState: 'opened',
      issueStatus: null,
      issuePoints: null,
      assigneeUsernames: ['coworker'],
      ownership: 'other',
      notes: '',
      isOnToday: false,
    },
  ],
  projects: [
    {
      id: 'project-1',
      title: 'Project',
      createsGitlabIssue: true,
    },
  ],
  days: [],
});

test('creating and refining a plan each completes with a single model turn', async () => {
  const service = new codexPlanningService.constructor();
  const calls = [];
  service._ensureStarted = async () => undefined;
  service._waitForHiveMemory = async () => undefined;
  service._request = async (method) => {
    if (method === 'account/read') return { account: { type: 'chatgpt' } };
    if (method === 'thread/start') return { thread: { id: 'planning-1' } };
    if (method === 'app/installed') return { apps: [] };
    if (method === 'mcpServerStatus/list') return { data: [] };
    return {};
  };
  service._runTurn = async (...args) => {
    calls.push(args);
    return JSON.stringify({
      title: 'Plan',
      summary: 'Brief',
      recommendations: [],
      taskUpdates: [],
      taskDeletions: [],
      suggestedTasks: [],
      warnings: [],
    });
  };
  const result = await service.createPlan(request);
  assert.equal(calls.length, 1);
  assert.equal(result.proposal.summary, 'Brief');
  assert.equal(calls[0][2].properties.summary.type, 'string');
  await service.refinePlan({
    sessionId: result.sessionId,
    feedback: 'Keep the afternoon free.',
  });
  assert.equal(calls.length, 2);
});

const localContext = sanitizeCodexChatLocalContext({
  capturedAt: '2026-09-22T12:00:00.000Z',
  projects: [{ id: 'relay-project', title: 'ODIN Relay' }],
  tasks: [
    {
      id: 'relay-task-1',
      title: 'Duplicate task',
      projectId: 'relay-project',
      projectTitle: 'ODIN Relay',
      created: 1_758_000_000_000,
      isDone: false,
      parentId: null,
      subTaskCount: 0,
      timeSpentMinutes: 30,
      hasNotes: true,
      dueDay: null,
      dueWithTime: null,
      repeatCfgId: null,
      issueType: 'GITLAB',
      issueId: '123',
      issueProviderId: 'gitlab-group',
    },
    {
      id: 'relay-task-2',
      title: 'Duplicate task',
      projectId: 'relay-project',
      projectTitle: 'ODIN Relay',
      created: 1_758_100_000_000,
      isDone: false,
      parentId: null,
      subTaskCount: 2,
      timeSpentMinutes: 0,
      hasNotes: false,
      dueDay: null,
      dueWithTime: null,
      repeatCfgId: null,
      issueType: 'GITLAB',
      issueId: '123',
      issueProviderId: 'gitlab-project',
    },
  ],
});

test('proposal validation accepts a known task in the requested horizon', () => {
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Weekly plan',
      summary: 'Start with the important task.',
      recommendations: [
        {
          taskId: 'task-1',
          taskTitle: 'Untrusted replacement title',
          scheduledDay: '2026-09-22',
          scheduledStart: '09:00',
          reason: 'It is due soon.',
          priority: 'high',
        },
      ],
      taskUpdates: [],
      suggestedTasks: [],
      warnings: [],
    },
    request,
  );

  assert.equal(proposal.recommendations.length, 1);
  assert.equal(proposal.recommendations[0].taskTitle, 'Important task');
});

test('proposal validation drops unknown, duplicate, and out-of-range schedules', () => {
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Weekly plan',
      summary: '',
      recommendations: [
        {
          taskId: 'unknown',
          scheduledDay: '2026-09-21',
          scheduledStart: null,
        },
        {
          taskId: 'task-1',
          scheduledDay: '2026-10-01',
          scheduledStart: null,
        },
      ],
      taskUpdates: [],
      suggestedTasks: [],
      warnings: [],
    },
    request,
  );

  assert.deepEqual(proposal.recommendations, []);
});

test('proposal validation excludes issues assigned to other people and warns', () => {
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Weekly plan',
      summary: '',
      recommendations: [
        {
          taskId: 'task-2',
          scheduledDay: '2026-09-22',
          scheduledStart: null,
        },
      ],
      taskUpdates: [],
      suggestedTasks: [],
      warnings: [],
    },
    request,
  );

  assert.deepEqual(proposal.recommendations, []);
  assert.match(proposal.warnings[0], /assigned to other people/);
});

test('today proposals accept reviewable task updates and sanitize suggestions', () => {
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Today plan',
      summary: 'Tighten the task and add the email follow-up.',
      recommendations: [],
      taskUpdates: [
        {
          taskId: 'task-1',
          title: 'Focused task title',
          notes: 'Do the smallest useful slice.',
          timeEstimateMinutes: 45,
          deadlineDay: '2026-09-25',
          scheduleAction: 'keep',
          todayMembership: 'keep',
          reason: 'This makes the next action explicit.',
        },
      ],
      suggestedTasks: [
        {
          title: 'Reply to the release email',
          source: 'Outlook email',
          reason: 'A response is requested.',
          description: 'Reply with the deployment window.',
          projectId: 'project-1',
          timeEstimateMinutes: 15,
          dueDay: '2026-09-22',
        },
      ],
      warnings: [],
    },
    { ...request, mode: 'today' },
  );

  assert.deepEqual(proposal.taskUpdates, [
    {
      taskId: 'task-1',
      taskTitle: 'Important task',
      title: 'Focused task title',
      notes: 'Do the smallest useful slice.',
      timeEstimateMinutes: 45,
      deadlineDay: '2026-09-25',
      scheduleAction: 'keep',
      todayMembership: 'keep',
      reason: 'This makes the next action explicit.',
    },
  ]);
  assert.equal(proposal.suggestedTasks[0].projectId, 'project-1');
});

test('planner proposals cannot edit tasks', () => {
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Weekly plan',
      summary: '',
      recommendations: [],
      taskUpdates: [
        {
          taskId: 'task-1',
          title: 'Unexpected edit',
          notes: null,
          timeEstimateMinutes: null,
          deadlineDay: null,
          scheduleAction: 'keep',
          todayMembership: 'keep',
        },
      ],
      suggestedTasks: [],
      warnings: [],
    },
    request,
  );

  assert.deepEqual(proposal.taskUpdates, []);
});

test('chat proposals enrich proven duplicate deletions from trusted local data', () => {
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Duplicate cleanup',
      summary: 'Keep the copy with tracked time.',
      recommendations: [],
      taskUpdates: [],
      taskDeletions: [
        {
          taskId: 'relay-task-2',
          retainedTaskId: 'relay-task-1',
          reason: 'Both tasks link the same GitLab issue.',
        },
      ],
      suggestedTasks: [],
      warnings: [],
    },
    { ...request, mode: 'today' },
    localContext,
  );

  assert.deepEqual(proposal.taskDeletions, [
    {
      taskId: 'relay-task-2',
      taskTitle: 'Duplicate task',
      retainedTaskId: 'relay-task-1',
      retainedTaskTitle: 'Duplicate task',
      reason: 'Both tasks link the same GitLab issue.',
      timeSpentMinutes: 0,
      hasNotes: false,
      subTaskCount: 2,
    },
  ]);
});

test('task deletion proposals require trusted duplicate evidence and chat context', () => {
  const rawProposal = {
    title: 'Unsafe cleanup',
    summary: '',
    recommendations: [],
    taskUpdates: [],
    taskDeletions: [
      {
        taskId: 'relay-task-1',
        retainedTaskId: 'unknown-task',
        reason: 'Unverified.',
      },
    ],
    suggestedTasks: [],
    warnings: [],
  };

  assert.deepEqual(
    validateCodexPlanningProposal(rawProposal, request, localContext).taskDeletions,
    [],
  );
  assert.deepEqual(validateCodexPlanningProposal(rawProposal, request).taskDeletions, []);
});

test('task deletion proposals reject repeating task occurrences', () => {
  const repeatingContext = {
    ...localContext,
    tasks: localContext.tasks.map((task, index) => ({
      ...task,
      repeatCfgId: index === 0 ? 'administrative-time-repeat' : null,
    })),
  };
  const proposal = validateCodexPlanningProposal(
    {
      title: 'Unsafe repeating-task cleanup',
      summary: '',
      recommendations: [],
      taskUpdates: [],
      taskDeletions: [
        {
          taskId: 'relay-task-1',
          retainedTaskId: 'relay-task-2',
          reason: 'Same GitLab issue.',
        },
      ],
      suggestedTasks: [],
      warnings: [],
    },
    { ...request, mode: 'today' },
    repeatingContext,
  );

  assert.deepEqual(proposal.taskDeletions, []);
});

test('request validation treats an invalid ownership value as unknown', () => {
  const validated = validateCodexPlanningRequest({
    ...request,
    tasks: [{ ...request.tasks[0], ownership: 'somebody-else' }],
  });

  assert.equal(validated.tasks[0].ownership, 'unknown');
});

test('request validation rejects oversized task snapshots', () => {
  assert.throws(
    () =>
      validateCodexPlanningRequest({
        ...request,
        tasks: Array.from({ length: 501 }, () => request.tasks[0]),
      }),
    /at most 500 tasks/,
  );
});

test('feedback validation trims valid guidance', () => {
  assert.deepEqual(
    validateCodexPlanningFeedbackRequest({
      sessionId: 'session-1',
      feedback: '  Keep Tuesday afternoon open.  ',
    }),
    {
      sessionId: 'session-1',
      feedback: 'Keep Tuesday afternoon open.',
    },
  );
});

test('feedback validation rejects empty and oversized guidance', () => {
  assert.throws(
    () =>
      validateCodexPlanningFeedbackRequest({
        sessionId: 'session-1',
        feedback: '   ',
      }),
    /Enter feedback/,
  );
  assert.throws(
    () =>
      validateCodexPlanningFeedbackRequest({
        sessionId: 'session-1',
        feedback: 'x'.repeat(2_001),
      }),
    /too long/,
  );
});

test('connected app input includes text references and structured mentions', () => {
  assert.deepEqual(
    buildCodexPlanningInput('Build a plan.', [
      { id: 'calendar-id', name: 'Microsoft Outlook Calendar' },
      { id: 'email-id', name: 'Microsoft Outlook Email' },
    ]),
    [
      {
        type: 'text',
        text: '$Microsoft Outlook Calendar $Microsoft Outlook Email\n\nBuild a plan.',
        text_elements: [],
      },
      {
        type: 'mention',
        name: 'Microsoft Outlook Calendar',
        path: 'app://calendar-id',
      },
      {
        type: 'mention',
        name: 'Microsoft Outlook Email',
        path: 'app://email-id',
      },
    ],
  );
});

test('workspace chat prompt includes fresh local context and safe tool guidance', () => {
  const prompt = buildCodexChatPrompt(
    'What should I do next?',
    localContext,
    true,
    { ...request, horizon: 'month', mode: 'today' },
    true,
    true,
    true,
    ['Microsoft Outlook Calendar', 'Microsoft Outlook Email', 'Microsoft Teams'],
    ['hive-memory', 'GitKraken'],
  );

  assert.match(prompt, /Current Super Productivity snapshot/);
  assert.match(prompt, /Supplemental local evidence/);
  assert.match(prompt, /ODIN Relay/);
  assert.match(prompt, /Important task/);
  assert.match(prompt, /Outlook Calendar/);
  assert.match(prompt, /Outlook Email/);
  assert.match(prompt, /hive-memory MCP tools/);
  assert.match(prompt, /Microsoft Teams/);
  assert.match(prompt, /GitKraken/);
  assert.match(prompt, /before cross-project prioritization/);
  assert.match(prompt, /explicit review/);
});

test('work inbox review asks a coordinator to parallelize bounded source research', () => {
  const prompt = buildCodexChatPrompt(
    'Review my work inbox.',
    localContext,
    true,
    { ...request, horizon: 'month', mode: 'today' },
    true,
    true,
    true,
    ['Microsoft Outlook Calendar', 'Microsoft Outlook Email', 'Microsoft Teams'],
    ['hive-memory'],
    'work-inbox-review',
  );

  assert.match(prompt, /coordinating agent/);
  assert.match(prompt, /child agents in parallel/);
  assert.match(prompt, /do not rescan them through MCP/);
  assert.match(prompt, /Do not let one unavailable or slow source block/);
});

test('workspace chat compacts large catalogs while retaining duplicate candidates', () => {
  const tasks = Array.from({ length: 10_000 }, (_, index) => ({
    id: `task-${index}`,
    title: `${index < 2 ? 'Duplicate task' : `Task ${index}`} ${'x'.repeat(300)}`,
    projectId: `project-${index % 500}`,
    projectTitle: `Project ${index % 500}`,
    created: index,
    isDone: index % 3 === 0,
    parentId: null,
    subTaskCount: index % 4,
    timeSpentMinutes: index,
    hasNotes: index % 2 === 0,
    dueDay: null,
    dueWithTime: null,
    issueType: index < 2 ? 'GITLAB' : null,
    issueId: index < 2 ? 'group/project#42' : null,
    issueProviderId: index < 2 ? 'provider-1' : null,
  }));
  tasks[1].projectId = tasks[0].projectId;
  const largeLocalContext = {
    capturedAt: '2026-10-06T12:00:00.000Z',
    projects: Array.from({ length: 2_000 }, (_, index) => ({
      id: `project-${index}`,
      title: `Project ${index} ${'p'.repeat(200)}`,
    })),
    tasks,
  };
  const largeRequest = {
    ...request,
    tasks: Array.from({ length: 500 }, (_, index) => ({
      ...request.tasks[0],
      id: `planning-task-${index}`,
      title: `Planning task ${index}`,
      notes: 'n'.repeat(5_000),
    })),
    projects: Array.from({ length: 500 }, (_, index) => ({
      id: `project-${index}`,
      title: `Project ${index} ${'p'.repeat(250)}`,
      createsGitlabIssue: false,
    })),
    days: Array.from({ length: 31 }, (_, dayIndex) => ({
      date: `2026-10-${String(dayIndex + 1).padStart(2, '0')}`,
      availableMinutes: 480,
      plannedMinutes: 0,
      scheduledItems: Array.from({ length: 100 }, (_, itemIndex) => ({
        title: `Event ${itemIndex} ${'e'.repeat(250)}`,
        start: itemIndex,
        end: itemIndex + 1,
        source: 'calendar',
      })),
    })),
    gitlabPortfolio: {
      refreshedAt: '2026-10-06T12:00:00.000Z',
      warnings: [],
      workItems: Array.from({ length: 500 }, (_, index) => ({
        ref: `group/project#${index}`,
        title: `Issue ${index}`,
        description: 'd'.repeat(2_000),
        projectPath: 'group/project',
        url: `https://gitlab.example/group/project/-/issues/${index}`,
        workItemType: 'Issue',
        state: 'opened',
        status: null,
        labels: [],
        milestone: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
        lastActivityAt: '2026-10-01T00:00:00Z',
        dueDay: null,
        weight: null,
        timeEstimateMinutes: 0,
        timeSpentMinutes: 0,
        assigneeUsernames: [],
        ownership: 'mine',
        importedTaskId: null,
        relationships: [],
      })),
      epics: Array.from({ length: 100 }, (_, index) => ({
        ref: `group&${index}`,
        title: `Epic ${index}`,
        description: 'e'.repeat(2_000),
        url: `https://gitlab.example/groups/group/-/epics/${index}`,
        state: 'opened',
        labels: [],
        startDay: null,
        dueDay: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      })),
    },
  };

  const compact = compactLocalContext(largeLocalContext);
  const prompt = buildCodexChatPrompt(
    'Review my work inbox and reconcile duplicate tasks.',
    largeLocalContext,
    true,
    largeRequest,
    true,
    true,
    true,
  );

  assert.ok(prompt.length < 650_000, `prompt length was ${prompt.length}`);
  assert.ok(compact.omittedTaskCount > 0);
  assert.deepEqual(
    compact.duplicateCandidateGroups[0].map(({ id }) => id),
    ['task-0', 'task-1'],
  );
});

test('workspace chat response schema always separates text from proposed changes', () => {
  const schema = buildCodexChatResponseSchema({ type: 'object' });

  assert.deepEqual(schema.required, ['message', 'proposal']);
  assert.deepEqual(schema.properties.proposal, { type: 'object' });
});

test('general chat prompt does not claim workspace access', () => {
  const prompt = buildGeneralChatPrompt("How's it going?", localContext, true);

  assert.match(prompt, /Current local task catalog/);
  assert.match(prompt, /ODIN Relay/);
  assert.match(prompt, /No live GitLab portfolio/);
  assert.doesNotMatch(prompt, /Current Super Productivity snapshot/);
});

test('unchanged task catalogs are reused from chat history', () => {
  const prompt = buildGeneralChatPrompt(
    'Which tasks are duplicates?',
    localContext,
    false,
  );

  assert.match(prompt, /task catalog was supplied earlier/);
  assert.doesNotMatch(prompt, /relay-task-1/);
});

test('chat options come from the App Server catalog', () => {
  const options = sanitizeCodexChatOptions(
    {
      data: [
        {
          model: 'gpt-fast',
          displayName: 'GPT Fast',
          description: 'Fast',
          isDefault: true,
          hidden: false,
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'Faster' },
            { reasoningEffort: 'medium', description: 'Balanced' },
          ],
        },
        { model: 'hidden-model', hidden: true },
      ],
    },
    {
      data: [
        {
          name: 'Default',
          mode: 'default',
          model: null,
          reasoning_effort: null,
        },
      ],
    },
  );

  assert.deepEqual(
    options.models.map(({ id }) => id),
    ['gpt-fast'],
  );
  assert.deepEqual(options.models[0].supportedReasoningEfforts, [
    { id: 'low', description: 'Faster' },
    { id: 'medium', description: 'Balanced' },
  ]);
  assert.deepEqual(options.modes, [
    { id: 'default', displayName: 'Default', model: null, reasoningEffort: null },
  ]);

  const settings = validateCodexChatSettings(
    {
      model: 'gpt-fast',
      reasoningEffort: 'low',
      mode: 'default',
      contextMode: 'auto',
    },
    options,
  );
  assert.deepEqual(buildCodexTurnOverrides(settings), {
    model: 'gpt-fast',
    effort: 'low',
    collaborationMode: {
      mode: 'default',
      settings: {
        model: 'gpt-fast',
        reasoning_effort: 'low',
        developer_instructions: null,
      },
    },
  });
});

test('planning recognizes ChatGPT model entitlement failures and chooses catalog fallbacks', () => {
  const error = new Error(
    '{"type":"error","status":400,"error":{"message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}',
  );
  assert.equal(unavailableCodexModelFromError(error), 'gpt-6.1-sol');
  assert.equal(unavailableCodexModelFromError(new Error('Network unavailable')), null);

  assert.deepEqual(
    codexPlanningModelFallbacks(
      {
        models: [
          {
            id: 'gpt-6.1-sol',
            displayName: 'GPT 6.1 Sol',
            description: '',
            isDefault: true,
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: [],
          },
          {
            id: 'gpt-compatible',
            displayName: 'Compatible',
            description: '',
            isDefault: false,
            defaultReasoningEffort: 'low',
            supportedReasoningEfforts: [],
          },
        ],
        modes: [],
      },
      new Set(['gpt-6.1-sol']),
    ).map(({ id }) => id),
    ['gpt-compatible'],
  );
});

test('workspace chat detects Hive Memory in the App Server MCP inventory', () => {
  assert.equal(hasHiveMemoryServer({ data: [{ name: 'hive-memory', tools: {} }] }), true);
  assert.equal(hasHiveMemoryServer({ data: [{ name: 'another-server' }] }), false);
  assert.deepEqual(
    parseMcpServers({
      data: [
        { name: 'hive-memory', tools: { memory_recall: {}, memory_store: {} } },
        { name: 'GitKraken', tools: [{ name: 'issues_assigned_to_me' }] },
      ],
    }),
    [
      { name: 'hive-memory', toolNames: ['memory_recall', 'memory_store'] },
      { name: 'GitKraken', toolNames: ['issues_assigned_to_me'] },
    ],
  );
});

test('workspace chat finds connected apps by runtime name when ids change', () => {
  const apps = [
    { id: 'dynamic-calendar-id', name: 'Microsoft Outlook Calendar' },
    { id: 'dynamic-email-id', name: 'Microsoft Outlook Email' },
  ];
  assert.equal(
    findConnectedAppByName(apps, /outlook.*calendar/i)?.id,
    'dynamic-calendar-id',
  );
  assert.equal(findConnectedAppByName(apps, /outlook.*email/i)?.id, 'dynamic-email-id');
});

test('planning inherits enterprise-managed approval policy', () => {
  const source = fs.readFileSync(modPath, 'utf8');

  assert.doesNotMatch(source, /approvalPolicy\s*:/);
  assert.match(source, /sandbox:\s*'read-only'/);
  assert.match(source, /sandboxPolicy:\s*\{\s*type:\s*'readOnly'/);
});
