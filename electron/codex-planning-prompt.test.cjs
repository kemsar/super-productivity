const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

require('ts-node/register/transpile-only');

const {
  buildCodexPlanningResearchPrompt,
  buildCodexPlanningProposalPrompt,
  buildCodexPlanningProposalSchema,
} = require(path.resolve(__dirname, 'codex-planning-prompt.util.ts'));

const request = {
  mode: 'planner',
  horizon: 'month',
  today: '2026-09-22',
  timeZone: 'America/Chicago',
  additionalInstructions: 'Protect the authentication release.',
  includeEmail: false,
  tasks: [],
  projects: [],
  days: [],
  gitlabPortfolio: {
    refreshedAt: '2026-09-22T12:00:00.000Z',
    workItems: [
      { ref: 'odin/auth#1', title: 'Rotate keys', description: '', milestone: null },
    ],
    epics: [{ ref: '&12', title: 'Authentication', description: '' }],
    warnings: [],
  },
};

test('research prompt requests portfolio reasoning, Hive recall, and Mermaid', () => {
  const prompt = buildCodexPlanningResearchPrompt(request, true, true);

  assert.match(prompt, /Hive Memory/);
  assert.match(prompt, /security exposure/);
  assert.match(prompt, /release groupings/);
  assert.match(prompt, /flowchart TD/);
  assert.match(prompt, /odin\/auth#1/);
});

test('proposal prompt separates reviewed mutations from the analysis', () => {
  const prompt = buildCodexPlanningProposalPrompt();

  assert.match(prompt, /structured proposal/);
  assert.match(prompt, /Never complete tasks/);
  assert.match(prompt, /taskDeletions to an empty array/);
});

test('proposal schema includes reviewable task deletions', () => {
  const schema = buildCodexPlanningProposalSchema();

  assert.ok(schema.required.includes('taskDeletions'));
  assert.deepEqual(schema.properties.taskDeletions.items.required, [
    'taskId',
    'retainedTaskId',
    'reason',
  ]);
});
