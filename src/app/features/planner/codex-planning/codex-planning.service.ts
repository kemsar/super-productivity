import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import {
  CodexChatLocalContext,
  CodexPlanningDaySnapshot,
  CodexPlanningHorizon,
  CodexPlanningMode,
  CodexPlanningRecommendation,
  CodexPlanningRequest,
  CodexPlanningSuggestedTask,
  CodexPlanningTaskDeletion,
  CodexPlanningTaskUpdate,
  CodexPlanningTaskOwnership,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { DateService } from '../../../core/date/date.service';
import { IssueProviderGitlab } from '../../issue/issue.model';
import { GitlabApiService } from '../../issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { selectAll as selectAllIssueProviders } from '../../issue/store/issue-provider.selectors';
import { ProjectService } from '../../project/project.service';
import { Task, TaskReminderOptionId } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { PlannerService } from '../planner.service';
import { ScheduleItemType } from '../planner.model';
import { PlannerActions } from '../store/planner.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDeadlineAutoPlanFields } from '../../tasks/util/get-deadline-auto-plan-fields';
import { CodexPlanningPortfolioService } from './codex-planning-portfolio.service';
import { IssueService } from '../../issue/issue.service';
import { GitlabIssue } from '../../issue/providers/gitlab/gitlab-issue.model';
import { getTaskPriority } from '../../tasks/task-priority.const';

const DAY_COUNTS: Record<CodexPlanningHorizon, number> = {
  day: 1,
  week: 7,
  month: 31,
};
const MAX_PLANNING_TASKS = 500;

const addDays = (date: Date, count: number): Date => {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + count);
  return copy;
};

const normalizedTaskTitle = (title: string): string =>
  title.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

const duplicateTaskKey = (task: Task): string | null => {
  if (task.parentId || task.repeatCfgId) return null;
  if (task.issueType === 'GITLAB' && task.issueId) {
    // A fully-qualified GitLab issue id (namespace/project#iid) is globally
    // stable even when the provider is replaced during a project/group move.
    // Including issueProviderId here hid exactly the duplicates created by
    // that migration.
    return JSON.stringify([task.projectId, 'GITLAB', task.issueId]);
  }
  if (!task.issueType) {
    return JSON.stringify([task.projectId, 'LOCAL', normalizedTaskTitle(task.title)]);
  }
  return null;
};

const comparePreservationValue = (left: Task, right: Task): number => {
  const richness = (task: Task): number =>
    [
      Number(task.timeSpent > 0) * 16,
      Number(Boolean(task.notes?.trim())) * 8,
      Number(Boolean(task.subTaskIds?.length)) * 4,
      Number(typeof task.dueDay === 'string' || typeof task.dueWithTime === 'number') * 2,
      Number(typeof task.deadlineDay === 'string'),
    ].reduce((total, value) => total + value, 0);
  return (
    richness(right) - richness(left) ||
    right.timeSpent - left.timeSpent ||
    (right.subTaskIds?.length ?? 0) - (left.subTaskIds?.length ?? 0) ||
    Number(left.isDone) - Number(right.isDone) ||
    left.created - right.created ||
    left.id.localeCompare(right.id)
  );
};

export const buildSafeDuplicateTaskDeletions = (
  tasks: ReadonlyArray<Task>,
): CodexPlanningTaskDeletion[] => {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = duplicateTaskKey(task);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(task);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((group) => {
    if (group.length < 2) return [];
    const [retainedTask, ...duplicates] = [...group].sort(comparePreservationValue);
    return duplicates.map((task) => ({
      taskId: task.id,
      taskTitle: task.title,
      retainedTaskId: retainedTask.id,
      retainedTaskTitle: retainedTask.title,
      reason:
        task.issueType === 'GITLAB'
          ? `Both tasks link the same GitLab issue. Keep the copy with the most useful local data.`
          : `Both top-level tasks have the same normalized title in the same project. Keep the copy with the most useful local data.`,
      timeSpentMinutes: Math.round(task.timeSpent / 60_000),
      hasNotes: Boolean(task.notes?.trim()),
      subTaskCount: task.subTaskIds?.length ?? 0,
    }));
  });
};

const isSafeTaskDeletionPair = (task: Task, retainedTask: Task): boolean => {
  if (
    task.id === retainedTask.id ||
    task.projectId !== retainedTask.projectId ||
    task.parentId ||
    retainedTask.parentId ||
    task.repeatCfgId ||
    retainedTask.repeatCfgId
  ) {
    return false;
  }
  if (!task.issueType && !retainedTask.issueType) {
    return normalizedTaskTitle(task.title) === normalizedTaskTitle(retainedTask.title);
  }
  return (
    task.issueType === 'GITLAB' &&
    retainedTask.issueType === 'GITLAB' &&
    !!task.issueId &&
    task.issueId === retainedTask.issueId
  );
};

export const toLocalScheduleTimestamp = (day: string, time: string): number | null => {
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!dayMatch || !timeMatch) {
    return null;
  }
  const date = new Date(
    Number(dayMatch[1]),
    Number(dayMatch[2]) - 1,
    Number(dayMatch[3]),
    Number(timeMatch[1]),
    Number(timeMatch[2]),
    0,
    0,
  );
  return date.getFullYear() === Number(dayMatch[1]) &&
    date.getMonth() === Number(dayMatch[2]) - 1 &&
    date.getDate() === Number(dayMatch[3]) &&
    date.getHours() === Number(timeMatch[1]) &&
    date.getMinutes() === Number(timeMatch[2])
    ? date.getTime()
    : null;
};

export const classifyPlanningTaskOwnership = (
  task: Task,
  currentGitlabUsernames: ReadonlyMap<string, string | null>,
): CodexPlanningTaskOwnership => {
  if (task.issueType !== 'GITLAB') {
    return 'local';
  }
  if (task.issueAssigneeUsernames === undefined) {
    return 'unknown';
  }
  if (task.issueAssigneeUsernames.length === 0) {
    return 'unassigned';
  }
  if (!task.issueProviderId) {
    return 'unknown';
  }
  const currentUsername = currentGitlabUsernames.get(task.issueProviderId);
  if (!currentUsername) {
    return 'unknown';
  }
  const normalizedCurrentUsername = currentUsername.toLocaleLowerCase();
  return task.issueAssigneeUsernames.some(
    (username) => username.toLocaleLowerCase() === normalizedCurrentUsername,
  )
    ? 'mine'
    : 'other';
};

const OWNERSHIP_SORT_ORDER: Record<CodexPlanningTaskOwnership, number> = {
  local: 0,
  mine: 0,
  unassigned: 1,
  other: 2,
  unknown: 3,
};

export interface CodexGitlabReconciliationResult {
  checked: number;
  completed: number;
  failed: number;
}

@Injectable({ providedIn: 'root' })
export class CodexPlanningService {
  private readonly _taskService = inject(TaskService);
  private readonly _taskSchedulingService = inject(TaskSchedulingService);
  private readonly _projectService = inject(ProjectService);
  private readonly _plannerService = inject(PlannerService);
  private readonly _dateService = inject(DateService);
  private readonly _gitlabApiService = inject(GitlabApiService);
  private readonly _portfolioService = inject(CodexPlanningPortfolioService);
  private readonly _issueService = inject(IssueService);
  private readonly _store = inject(Store);

  async reconcileClosedGitlabTasks(): Promise<CodexGitlabReconciliationResult> {
    const tasks = (await firstValueFrom(this._taskService.allTasks$)).filter(
      (task) =>
        !task.isDone &&
        task.issueType === 'GITLAB' &&
        !!task.issueId &&
        !!task.issueProviderId,
    );
    const result: CodexGitlabReconciliationResult = {
      checked: tasks.length,
      completed: 0,
      failed: 0,
    };
    const taskGroups = new Map<string, Task[]>();
    for (const task of tasks) {
      const key = `${task.issueProviderId}\u0000${task.issueId}`;
      const group = taskGroups.get(key) ?? [];
      group.push(task);
      taskGroups.set(key, group);
    }
    const groups = [...taskGroups.values()];
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (nextIndex < groups.length) {
        const group = groups[nextIndex++];
        const task = group[0];
        try {
          const issue = (await this._issueService.getById(
            'GITLAB',
            task.issueId!,
            task.issueProviderId!,
          )) as GitlabIssue | null;
          if (!issue) {
            result.failed += group.length;
            continue;
          }
          if (issue.state !== 'closed') {
            continue;
          }
          for (const duplicateTask of group) {
            this._taskService.update(duplicateTask.id, {
              isDone: true,
              issueState: 'closed',
              issueLastSyncedValues: {
                ...(duplicateTask.issueLastSyncedValues ?? {}),
                state: 'closed',
              },
            });
            result.completed++;
          }
        } catch {
          result.failed += group.length;
        }
      }
    };
    const workerCount = Math.min(6, groups.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return result;
  }

  async buildChatLocalContext(): Promise<CodexChatLocalContext> {
    const [tasks, projects] = await Promise.all([
      firstValueFrom(this._taskService.allTasks$),
      firstValueFrom(this._projectService.list$),
    ]);
    const projectsById = new Map(projects.map((project) => [project.id, project.title]));
    return {
      capturedAt: new Date().toISOString(),
      tasks: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        projectId: task.projectId,
        projectTitle: projectsById.get(task.projectId) ?? null,
        created: Number.isFinite(task.created) ? task.created : 0,
        isDone: task.isDone,
        parentId: task.parentId ?? null,
        subTaskCount: task.subTaskIds?.length ?? 0,
        timeSpentMinutes: Math.round(task.timeSpent / 60_000),
        hasNotes: Boolean(task.notes?.trim()),
        dueDay: task.dueDay ?? null,
        dueWithTime: task.dueWithTime ?? null,
        repeatCfgId: task.repeatCfgId ?? null,
        issueType: task.issueType ?? null,
        issueId: task.issueId ?? null,
        issueProviderId: task.issueProviderId ?? null,
      })),
      projects: projects.map((project) => ({ id: project.id, title: project.title })),
    };
  }

  async findDuplicateTaskDeletions(): Promise<CodexPlanningTaskDeletion[]> {
    return buildSafeDuplicateTaskDeletions(
      await firstValueFrom(this._taskService.allTasks$),
    );
  }

  async buildRequest(
    horizon: CodexPlanningHorizon,
    additionalInstructions: string,
    includeEmail: boolean,
    mode: CodexPlanningMode = 'planner',
    prioritizedTaskIds: readonly string[] = [],
  ): Promise<CodexPlanningRequest> {
    const [tasks, projects, issueProviders] = await Promise.all([
      firstValueFrom(this._taskService.allTasks$),
      firstValueFrom(this._projectService.list$),
      firstValueFrom(this._store.select(selectAllIssueProviders)),
    ]);
    const openTasks = tasks.filter((task) => !task.isDone);
    const gitlabProviders = issueProviders.filter(
      (provider): provider is IssueProviderGitlab =>
        provider.issueProviderKey === 'GITLAB',
    );
    const currentGitlabUsernames = await this._getCurrentGitlabUsernames(gitlabProviders);
    const gitlabPortfolio = await this._portfolioService.buildPortfolio(
      gitlabProviders,
      openTasks,
      currentGitlabUsernames,
    );
    const gitlabIssueCreationProjectIds =
      this._getGitlabIssueCreationProjectIds(gitlabProviders);
    const todayTaskIds = new Set(this._taskService.todayList());
    const projectsById = new Map(projects.map((project) => [project.id, project.title]));
    const todayDate = this._dateService.getLogicalTodayDate();
    const today = this._dateService.todayStr(todayDate);
    const dayDates = Array.from({ length: DAY_COUNTS[horizon] }, (_, index) =>
      this._dateService.todayStr(addDays(todayDate, index)),
    );
    const days = await Promise.all(
      dayDates.map(async (dayDate): Promise<CodexPlanningDaySnapshot> => {
        const day = await firstValueFrom(this._plannerService.getDayOnce$(dayDate));
        return {
          date: dayDate,
          availableMinutes:
            day?.availableHours === undefined
              ? null
              : Math.round(day.availableHours * 60),
          plannedMinutes: Math.round((day?.timeEstimate ?? 0) / 60_000),
          scheduledItems: (day?.scheduledIItems ?? []).map((item) => ({
            title:
              (item.type === ScheduleItemType.Task
                ? item.task.title
                : item.type === ScheduleItemType.CalEvent
                  ? item.calendarEvent.title
                  : item.repeatCfg.title) ?? '',
            start: item.start,
            end: item.end,
            source:
              item.type === ScheduleItemType.Task
                ? 'task'
                : item.type === ScheduleItemType.CalEvent
                  ? 'calendar'
                  : 'repeat',
          })),
        };
      }),
    );

    const prioritized = new Set(prioritizedTaskIds);
    return {
      mode,
      horizon,
      today,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      additionalInstructions,
      includeEmail,
      tasks: openTasks
        .map((task) => ({
          task,
          ownership: classifyPlanningTaskOwnership(task, currentGitlabUsernames),
        }))
        .sort(
          (a, b) =>
            Number(prioritized.has(b.task.id)) - Number(prioritized.has(a.task.id)) ||
            OWNERSHIP_SORT_ORDER[a.ownership] - OWNERSHIP_SORT_ORDER[b.ownership],
        )
        .slice(0, MAX_PLANNING_TASKS)
        .map(({ task, ownership }) => ({
          id: task.id,
          title: task.title,
          projectTitle: projectsById.get(task.projectId) ?? null,
          timeEstimateMinutes: Math.round(task.timeEstimate / 60_000),
          timeSpentMinutes: Math.round(task.timeSpent / 60_000),
          dueDay: task.dueDay ?? null,
          dueWithTime: task.dueWithTime ?? null,
          deadlineDay: task.deadlineDay ?? null,
          deadlineWithTime: task.deadlineWithTime ?? null,
          issueType: task.issueType ?? null,
          issueId: task.issueId ?? null,
          issueState: task.issueState ?? null,
          issueStatus: task.issueStatus ?? null,
          issuePoints: task.issuePoints ?? null,
          assigneeUsernames: task.issueAssigneeUsernames ?? [],
          ownership,
          notes: task.notes ?? '',
          isOnToday: todayTaskIds.has(task.id),
          priority: getTaskPriority(task.priority),
        })),
      projects: projects.map((project) => ({
        id: project.id,
        title: project.title,
        createsGitlabIssue: gitlabIssueCreationProjectIds.has(project.id),
      })),
      days,
      gitlabPortfolio:
        openTasks.length > MAX_PLANNING_TASKS
          ? {
              ...gitlabPortfolio,
              warnings: [
                ...gitlabPortfolio.warnings,
                `${openTasks.length - MAX_PLANNING_TASKS} open local tasks were omitted from this bounded planning snapshot.`,
              ],
            }
          : gitlabPortfolio,
    };
  }

  private _getGitlabIssueCreationProjectIds(
    providers: IssueProviderGitlab[],
  ): Set<string> {
    const projectIds = new Set<string>();
    for (const provider of providers) {
      if (!provider.isEnabled || !provider.token || !provider.isAutoCreateIssues) {
        continue;
      }
      if (typeof provider.defaultProjectId === 'string') {
        projectIds.add(provider.defaultProjectId);
      }
      for (const entry of Object.values(provider.treeImportMapping ?? {})) {
        projectIds.add(entry.spProjectId);
      }
    }
    return projectIds;
  }

  private async _getCurrentGitlabUsernames(
    providers: IssueProviderGitlab[],
  ): Promise<Map<string, string | null>> {
    const relevantProviders = providers.filter(
      (provider) => provider.isEnabled && !!provider.token,
    );
    const entries = await Promise.all(
      relevantProviders.map(async (provider): Promise<[string, string | null]> => {
        try {
          const user = await firstValueFrom(
            this._gitlabApiService.getCurrentUser$(provider),
          );
          return [provider.id, user.username || null];
        } catch {
          return [provider.id, null];
        }
      }),
    );
    return new Map(entries);
  }

  async applyRecommendations(
    recommendations: CodexPlanningRecommendation[],
  ): Promise<number> {
    const tasks = await firstValueFrom(this._taskService.allTasks$);
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    let applied = 0;

    for (const recommendation of recommendations) {
      const task = tasksById.get(recommendation.taskId);
      if (!task || task.isDone) {
        continue;
      }
      if (recommendation.scheduledStart) {
        const timestamp = toLocalScheduleTimestamp(
          recommendation.scheduledDay,
          recommendation.scheduledStart,
        );
        if (timestamp === null) {
          continue;
        }
        this._taskSchedulingService.scheduleTask(
          task as Task,
          timestamp,
          TaskReminderOptionId.DoNotRemind,
        );
      } else {
        this._store.dispatch(
          PlannerActions.planTaskForDay({
            task,
            day: recommendation.scheduledDay,
            isShowSnack: false,
          }),
        );
      }
      applied += 1;
    }
    if (recommendations.length >= 50) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return applied;
  }

  async applyTaskUpdates(updates: CodexPlanningTaskUpdate[]): Promise<number> {
    const tasks = await firstValueFrom(this._taskService.allTasks$);
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    const todayTaskIds = new Set(this._taskService.todayList());
    let applied = 0;

    for (const update of updates) {
      const task = tasksById.get(update.taskId);
      if (!task || task.isDone) {
        continue;
      }
      const changes: {
        title?: string;
        notes?: string;
        timeEstimate?: number;
      } = {};
      if (update.title !== null && update.title !== task.title) {
        changes.title = update.title;
      }
      if (update.notes !== null && update.notes !== (task.notes ?? '')) {
        changes.notes = update.notes;
      }
      if (update.timeEstimateMinutes !== null) {
        const timeEstimate = update.timeEstimateMinutes * 60_000;
        if (timeEstimate !== task.timeEstimate) {
          changes.timeEstimate = timeEstimate;
        }
      }

      let changed = false;
      if (Object.keys(changes).length > 0) {
        this._taskService.update(task.id, changes);
        changed = true;
      }
      if (update.deadlineDay !== null && update.deadlineDay !== task.deadlineDay) {
        this._store.dispatch(
          TaskSharedActions.setDeadline({
            taskId: task.id,
            deadlineDay: update.deadlineDay,
            ...getDeadlineAutoPlanFields(this._dateService, update.deadlineDay),
          }),
        );
        changed = true;
      }
      if (
        update.scheduleAction === 'unschedule' &&
        (typeof task.dueDay === 'string' || typeof task.dueWithTime === 'number')
      ) {
        this._store.dispatch(TaskSharedActions.unscheduleTask({ id: task.id }));
        todayTaskIds.delete(task.id);
        changed = true;
      }
      if (update.todayMembership === 'add' && !todayTaskIds.has(task.id)) {
        this._store.dispatch(
          TaskSharedActions.planTasksForToday({
            taskIds: [task.id],
            today: this._dateService.todayStr(),
            startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
            parentTaskMap: { [task.id]: task.parentId },
          }),
        );
        todayTaskIds.add(task.id);
        changed = true;
      } else if (update.todayMembership === 'remove' && todayTaskIds.has(task.id)) {
        this._store.dispatch(TaskSharedActions.unscheduleTask({ id: task.id }));
        todayTaskIds.delete(task.id);
        changed = true;
      }
      if (changed) {
        applied += 1;
      }
    }
    if (updates.length >= 50) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return applied;
  }

  async applyTaskDeletions(deletions: CodexPlanningTaskDeletion[]): Promise<number> {
    const tasks = await firstValueFrom(this._taskService.allTasks$);
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    const requestedTaskIds = new Set(deletions.map(({ taskId }) => taskId));
    const validTaskIds = deletions
      .filter(({ taskId, retainedTaskId }) => {
        const task = tasksById.get(taskId);
        const retainedTask = tasksById.get(retainedTaskId);
        return (
          !!task &&
          !!retainedTask &&
          !requestedTaskIds.has(retainedTaskId) &&
          isSafeTaskDeletionPair(task, retainedTask)
        );
      })
      .map(({ taskId }) => taskId)
      .filter((taskId, index, taskIds) => taskIds.indexOf(taskId) === index);

    if (validTaskIds.length) {
      this._taskService.removeMultipleTasks(validTaskIds);
    }
    return validTaskIds.length;
  }

  async createSuggestedTask(suggestion: CodexPlanningSuggestedTask): Promise<string> {
    const [projects, tasks] = await Promise.all([
      firstValueFrom(this._projectService.list$),
      firstValueFrom(this._taskService.allTasks$),
    ]);
    const projectId = suggestion.projectId;
    if (!projectId || !projects.some((project) => project.id === projectId)) {
      throw new Error('Choose a project before creating the task.');
    }
    const normalizedTitle = normalizedTaskTitle(suggestion.title);
    const existingTask = tasks.find(
      (task) =>
        !task.isDone &&
        !task.parentId &&
        task.projectId === projectId &&
        normalizedTaskTitle(task.title) === normalizedTitle,
    );
    if (existingTask) {
      throw new Error(`A matching open task already exists: ${existingTask.title}`);
    }
    return this._taskService.add(
      suggestion.title,
      false,
      {
        projectId,
        notes: suggestion.description,
        timeEstimate: (suggestion.timeEstimateMinutes ?? 0) * 60_000,
        dueDay: suggestion.dueDay ?? undefined,
      },
      false,
      true,
    );
  }
}
