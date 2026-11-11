import {
  CodexChatLocalContext,
  CodexChatLocalTaskSnapshot,
  CodexPlanningTaskDeletion,
} from './shared-with-frontend/codex-planning.model';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown, maxLength: number): string =>
  typeof value === 'string' ? value.slice(0, maxLength) : '';

const normalizedTitle = (title: string): string =>
  title.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

export const isSafeCodexTaskDeletionPair = (
  task: CodexChatLocalTaskSnapshot,
  retainedTask: CodexChatLocalTaskSnapshot,
): boolean => {
  if (
    task.id === retainedTask.id ||
    task.projectId !== retainedTask.projectId ||
    task.parentId !== null ||
    retainedTask.parentId !== null ||
    task.repeatCfgId !== null ||
    retainedTask.repeatCfgId !== null
  ) {
    return false;
  }

  if (task.issueType === null && retainedTask.issueType === null) {
    return normalizedTitle(task.title) === normalizedTitle(retainedTask.title);
  }

  return (
    task.issueType === 'GITLAB' &&
    retainedTask.issueType === 'GITLAB' &&
    task.issueId !== null &&
    task.issueId === retainedTask.issueId
  );
};

export const validateCodexTaskDeletions = (
  value: unknown,
  localContext?: CodexChatLocalContext,
): CodexPlanningTaskDeletion[] => {
  if (!localContext || !Array.isArray(value)) {
    return [];
  }
  const tasksById = new Map(localContext.tasks.map((task) => [task.id, task]));
  const seenTaskIds = new Set<string>();
  const deletions: CodexPlanningTaskDeletion[] = [];

  for (const raw of value.slice(0, localContext.tasks.length)) {
    if (!isRecord(raw)) {
      continue;
    }
    const taskId = text(raw.taskId, 200);
    const retainedTaskId = text(raw.retainedTaskId, 200);
    const task = tasksById.get(taskId);
    const retainedTask = tasksById.get(retainedTaskId);
    if (
      !task ||
      !retainedTask ||
      seenTaskIds.has(taskId) ||
      !isSafeCodexTaskDeletionPair(task, retainedTask)
    ) {
      continue;
    }
    seenTaskIds.add(taskId);
    deletions.push({
      taskId,
      taskTitle: task.title,
      retainedTaskId,
      retainedTaskTitle: retainedTask.title,
      reason: text(raw.reason, 600),
      timeSpentMinutes: task.timeSpentMinutes,
      hasNotes: task.hasNotes,
      subTaskCount: task.subTaskCount,
    });
  }

  const deletedTaskIds = new Set(deletions.map(({ taskId }) => taskId));
  return deletions.filter(({ retainedTaskId }) => !deletedTaskIds.has(retainedTaskId));
};
