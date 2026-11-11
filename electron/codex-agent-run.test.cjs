const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildCoordinatorPrompt,
  coordinatorOutputSchema,
  createAgentBranchName,
  gitRemoteMatchesProject,
  hasSuccessfulHiveMemoryRead,
  requiredHiveMcpCodexArgs,
  sanitizeCoordinatorWorkers,
  validateCodexAgentRunPlanRequest,
} = require('./codex-agent-run.util.js');

const request = validateCodexAgentRunPlanRequest({
  title: 'ODIN run',
  instructions: 'Keep the release stable.',
  issues: [
    {
      taskId: 'task-1',
      taskTitle: 'Fix event stream',
      taskNotes: 'Acceptance criteria',
      projectTitle: 'ODIN Relay',
      issueId: 'cu/odin-relay#42',
      issueProviderId: 'provider-1',
      gitlabProjectPath: 'cu/odin-relay',
    },
    {
      taskId: 'task-2',
      taskTitle: 'Document event stream',
      taskNotes: '',
      projectTitle: 'ODIN Relay',
      issueId: 'cu/odin-relay#43',
      issueProviderId: 'provider-1',
      gitlabProjectPath: 'cu/odin-relay',
    },
  ],
  repositories: [
    {
      gitlabProjectPath: 'cu/odin-relay',
      repositoryPath: '/code/odin-relay',
      baseBranch: 'develop',
    },
  ],
  model: 'gpt-5',
  reasoningEffort: 'high',
});

test('Git remote matching supports HTTPS and SSH without accepting sibling projects', () => {
  assert.equal(
    gitRemoteMatchesProject('https://gitlab.example/cu/odin-relay.git', 'cu/odin-relay'),
    true,
  );
  assert.equal(
    gitRemoteMatchesProject('git@gitlab.example:cu/odin-relay.git', 'cu/odin-relay'),
    true,
  );
  assert.equal(
    gitRemoteMatchesProject('git@gitlab.example:cu/odin-relay-api.git', 'cu/odin-relay'),
    false,
  );
});

test('agent branch names are bounded and issue-specific', () => {
  assert.equal(
    createAgentBranchName('cu/odin-relay#42', '12345678-abcd', 'Fix Event Streams!'),
    'sp-agent/42-fix-event-streams-12345678',
  );
});

test('coordinator permits only scoped Hive Memory writes outside the worktree', () => {
  const prompt = buildCoordinatorPrompt(request);

  assert.match(prompt, /Hive Memory continuity entries are the only permitted MCP write/);
  assert.match(prompt, /call Hive Memory project_status/);
  assert.match(prompt, /stop and report the failure instead of producing a plan/);
  assert.match(prompt, /never push, create or update merge requests/);
});

test('agent subprocesses require Hive and wait for optional MCP startup', () => {
  assert.deepEqual(requiredHiveMcpCodexArgs(), [
    '-c',
    'mcp_optional_startup_grace_ms=0',
    '-c',
    'mcp_servers.hive-memory.required=true',
  ]);
});

test('coordinator accepts only a completed Hive Memory read', () => {
  const completed = JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'mcp_tool_call',
      server: 'hive-memory',
      tool: 'project_status',
      status: 'completed',
      error: null,
    },
  });
  const failed = JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'mcp_tool_call',
      server: 'hive-memory',
      tool: 'memory_recall',
      status: 'failed',
      error: { message: 'unavailable' },
    },
  });

  assert.equal(hasSuccessfulHiveMemoryRead(completed), true);
  assert.equal(hasSuccessfulHiveMemoryRead(failed), false);
  assert.equal(hasSuccessfulHiveMemoryRead('not json'), false);
});

test('run request requires a repository mapping for every selected GitLab project', () => {
  assert.throws(
    () =>
      validateCodexAgentRunPlanRequest({
        ...request,
        repositories: [],
      }),
    /Choose a local repository/,
  );
});

test('coordinator output is bound to selected issues and preserves dependencies', () => {
  const plan = sanitizeCoordinatorWorkers(
    {
      summary: 'Implement before documenting.',
      workers: [
        {
          issueId: 'cu/odin-relay#42',
          title: 'Implementation',
          objective: 'Fix delivery.',
          prompt: 'Implement and test.',
          dependsOn: [],
        },
        {
          issueId: 'cu/odin-relay#43',
          title: 'Documentation',
          objective: 'Update docs.',
          prompt: 'Document the verified behavior.',
          dependsOn: ['cu/odin-relay#42', 'unknown#1'],
        },
      ],
    },
    request,
  );

  assert.equal(plan.workers.length, 2);
  assert.deepEqual(plan.workers[1].dependsOn, ['cu/odin-relay#42']);
  assert.equal(plan.workers[0].repositoryPath, '/code/odin-relay');
});

test('coordinator schema requires one worker for every selected issue', () => {
  const schema = coordinatorOutputSchema(request.issues.map((issue) => issue.issueId));
  const workers = schema.properties.workers;

  assert.equal(workers.minItems, 2);
  assert.equal(workers.maxItems, 2);
  assert.deepEqual(workers.items.properties.issueId.enum, [
    'cu/odin-relay#42',
    'cu/odin-relay#43',
  ]);
});

test('coordinator omissions and duplicates are reconciled to the selected issues', () => {
  const plan = sanitizeCoordinatorWorkers(
    {
      summary: 'Partial plan',
      workers: [
        {
          issueId: 'cu/odin-relay#42',
          title: 'One',
          objective: 'One',
          prompt: 'One',
          dependsOn: [],
        },
        {
          issueId: 'cu/odin-relay#42',
          title: 'Duplicate',
          objective: 'Duplicate',
          prompt: 'Duplicate',
          dependsOn: [],
        },
      ],
    },
    request,
  );

  assert.deepEqual(
    plan.workers.map((worker) => worker.issueId),
    ['cu/odin-relay#42', 'cu/odin-relay#43'],
  );
  assert.match(plan.workers[1].prompt, /Document event stream/);
  assert.match(plan.summary, /1 selected issue worker was reconstructed/);
});

test('coordinator cannot create a dependency cycle', () => {
  assert.throws(
    () =>
      sanitizeCoordinatorWorkers(
        {
          summary: 'Circular plan',
          workers: [
            {
              issueId: 'cu/odin-relay#42',
              title: 'One',
              objective: 'One',
              prompt: 'One',
              dependsOn: ['cu/odin-relay#43'],
            },
            {
              issueId: 'cu/odin-relay#43',
              title: 'Two',
              objective: 'Two',
              prompt: 'Two',
              dependsOn: ['cu/odin-relay#42'],
            },
          ],
        },
        request,
      ),
    /circular worker dependency/,
  );
});
