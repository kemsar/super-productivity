import { Task } from '../../tasks/task.model';
import { buildAgentRunCandidates } from './agent-run-center.service';

const task = (changes: Partial<Task>): Task =>
  ({
    id: 'task',
    title: 'Task',
    notes: '',
    projectId: 'project-1',
    isDone: false,
    issueType: 'GITLAB',
    issueId: 'cu/odin-relay#42',
    issueProviderId: 'provider-1',
    ...changes,
  }) as Task;

describe('buildAgentRunCandidates', () => {
  it('returns open GitLab-linked tasks with their canonical project path', () => {
    const candidates = buildAgentRunCandidates(
      [task({ title: 'Validate event streams', notes: 'Acceptance criteria' })],
      [{ id: 'project-1', title: 'ODIN Relay' }],
    );

    expect(candidates).toEqual([
      jasmine.objectContaining({
        taskTitle: 'Validate event streams',
        taskNotes: 'Acceptance criteria',
        projectTitle: 'ODIN Relay',
        issueId: 'cu/odin-relay#42',
        gitlabProjectPath: 'cu/odin-relay',
      }),
    ]);
  });

  it('excludes completed, local, and malformed issue tasks', () => {
    const candidates = buildAgentRunCandidates(
      [
        task({ id: 'done', isDone: true }),
        task({ id: 'local', issueType: undefined, issueId: undefined }),
        task({ id: 'malformed', issueId: 'missing-iid' }),
        task({ id: 'subtask', parentId: 'parent' }),
      ],
      [{ id: 'project-1', title: 'ODIN Relay' }],
    );

    expect(candidates).toEqual([]);
  });

  it('deduplicates local tasks linked to the same GitLab issue', () => {
    const candidates = buildAgentRunCandidates(
      [task({ id: 'first' }), task({ id: 'duplicate' })],
      [{ id: 'project-1', title: 'ODIN Relay' }],
    );

    expect(candidates.length).toBe(1);
    expect(candidates[0].taskId).toBe('first');
  });
});
