import {
  buildSafeDuplicateTaskDeletions,
  classifyPlanningTaskOwnership,
  toLocalScheduleTimestamp,
} from './codex-planning.service';
import { Task } from '../../tasks/task.model';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import { CodexPlanningService } from './codex-planning.service';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { ProjectService } from '../../project/project.service';
import { PlannerService } from '../planner.service';
import { DateService } from '../../../core/date/date.service';
import { GitlabApiService } from '../../issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { Store } from '@ngrx/store';
import { signal } from '@angular/core';
import { CodexPlanningPortfolioService } from './codex-planning-portfolio.service';
import { IssueService } from '../../issue/issue.service';
import { getDbDateStr } from '../../../util/get-db-date-str';

describe('toLocalScheduleTimestamp', () => {
  it('creates a local timestamp for a valid date and time', () => {
    const timestamp = toLocalScheduleTimestamp('2026-09-21', '09:30');
    const date = new Date(timestamp as number);

    expect(date.getFullYear()).toBe(2026);
    expect(date.getMonth()).toBe(8);
    expect(date.getDate()).toBe(21);
    expect(date.getHours()).toBe(9);
    expect(date.getMinutes()).toBe(30);
  });

  it('rejects invalid dates and times', () => {
    expect(toLocalScheduleTimestamp('2026-02-30', '09:30')).toBeNull();
    expect(toLocalScheduleTimestamp('2026-09-21', '24:00')).toBeNull();
  });
});

describe('buildSafeDuplicateTaskDeletions', () => {
  it('keeps the richest copy of an exact local duplicate', () => {
    const base = {
      title: 'Prepare release notes',
      projectId: 'project-1',
      created: 100,
      timeSpent: 0,
      isDone: false,
    } as Task;

    const deletions = buildSafeDuplicateTaskDeletions([
      { ...base, id: 'empty-copy' },
      {
        ...base,
        id: 'rich-copy',
        notes: 'Keep the evidence',
        timeSpent: 1_800_000,
        subTaskIds: ['subtask-1'],
      },
    ]);

    expect(deletions).toEqual([
      jasmine.objectContaining({
        taskId: 'empty-copy',
        retainedTaskId: 'rich-copy',
      }),
    ]);
  });

  it('never treats repeating occurrences as duplicate tasks', () => {
    const repeatingTask = {
      title: '#4 Administrative Time',
      projectId: 'project-1',
      timeSpent: 0,
      isDone: false,
      issueType: 'GITLAB',
      issueProviderId: 'gitlab-group',
      issueId: 'group/team#4',
      repeatCfgId: 'administrative-time-repeat',
    } as Task;

    expect(
      buildSafeDuplicateTaskDeletions([
        {
          ...repeatingTask,
          id: 'monday',
          created: 100,
          dueDay: '2026-10-06',
        },
        {
          ...repeatingTask,
          id: 'tuesday',
          created: 200,
          dueDay: '2026-10-07',
        },
      ]),
    ).toEqual([]);
  });

  it('reconciles the same GitLab issue across replaced provider ids', () => {
    const base = {
      title: '#132 Validate Boulder Boomi event streams',
      projectId: 'relay-project',
      created: 100,
      timeSpent: 0,
      isDone: false,
      issueType: 'GITLAB',
      issueId: 'universityofcolorado/uis/eip/odin/odin-pipes#132',
    } as Task;

    const deletions = buildSafeDuplicateTaskDeletions([
      {
        ...base,
        id: 'legacy-task',
        issueProviderId: 'legacy-project-provider',
        notes: 'Keep this context',
      },
      {
        ...base,
        id: 'group-import-copy',
        issueProviderId: 'new-group-provider',
        created: 200,
      },
    ]);

    expect(deletions).toEqual([
      jasmine.objectContaining({
        taskId: 'group-import-copy',
        retainedTaskId: 'legacy-task',
      }),
    ]);
  });
});

describe('classifyPlanningTaskOwnership', () => {
  const task = (changes: Partial<Task>): Task =>
    ({
      issueType: 'GITLAB',
      issueProviderId: 'gitlab-1',
      ...changes,
    }) as Task;
  const users = new Map([['gitlab-1', 'Kevin']]);

  it('classifies the current user before unassigned GitLab work', () => {
    expect(
      classifyPlanningTaskOwnership(
        task({ issueAssigneeUsernames: ['coworker', 'kevin'] }),
        users,
      ),
    ).toBe('mine');
    expect(
      classifyPlanningTaskOwnership(task({ issueAssigneeUsernames: [] }), users),
    ).toBe('unassigned');
  });

  it('keeps other and unresolved GitLab ownership out of schedulable groups', () => {
    expect(
      classifyPlanningTaskOwnership(
        task({ issueAssigneeUsernames: ['coworker'] }),
        users,
      ),
    ).toBe('other');
    expect(classifyPlanningTaskOwnership(task({}), users)).toBe('unknown');
    expect(
      classifyPlanningTaskOwnership(
        task({ issueAssigneeUsernames: ['coworker'] }),
        new Map(),
      ),
    ).toBe('unknown');
  });

  it('keeps non-GitLab tasks schedulable as local work', () => {
    expect(classifyPlanningTaskOwnership(task({ issueType: undefined }), users)).toBe(
      'local',
    );
  });
});

describe('CodexPlanningService reviewed changes', () => {
  let service: CodexPlanningService;
  let taskService: jasmine.SpyObj<TaskService>;
  let store: jasmine.SpyObj<Store>;
  let tasks$: BehaviorSubject<Task[]>;
  let issueService: jasmine.SpyObj<IssueService>;

  beforeEach(() => {
    tasks$ = new BehaviorSubject<Task[]>([
      {
        id: 'task-1',
        title: 'Original title',
        projectId: 'project-1',
        created: 1_758_000_000_000,
        notes: '',
        timeEstimate: 0,
        timeSpent: 1_800_000,
        isDone: false,
        parentId: undefined,
        deadlineDay: undefined,
        dueWithTime: new Date(2026, 8, 21, 17).getTime(),
      } as Task,
    ]);
    taskService = jasmine.createSpyObj<TaskService>(
      'TaskService',
      ['add', 'update', 'removeMultipleTasks'],
      {
        allTasks$: tasks$.asObservable(),
        todayList: signal<string[]>([]),
      },
    );
    store = jasmine.createSpyObj<Store>('Store', ['dispatch', 'select']);
    issueService = jasmine.createSpyObj<IssueService>('IssueService', ['getById']);

    TestBed.configureTestingModule({
      providers: [
        CodexPlanningService,
        { provide: TaskService, useValue: taskService },
        {
          provide: TaskSchedulingService,
          useValue: { scheduleTask: jasmine.createSpy('scheduleTask') },
        },
        {
          provide: ProjectService,
          useValue: { list$: of([{ id: 'project-1', title: 'Project' }]) },
        },
        { provide: PlannerService, useValue: { getDayOnce$: () => of(undefined) } },
        {
          provide: DateService,
          useValue: {
            todayStr: (date?: Date) => getDbDateStr(date ?? new Date(2026, 8, 21)),
            getLogicalTodayDate: () => new Date(2026, 8, 21),
            getStartOfNextDayDiffMs: () => 0,
          },
        },
        { provide: GitlabApiService, useValue: {} },
        {
          provide: CodexPlanningPortfolioService,
          useValue: {
            buildPortfolio: async () => ({
              refreshedAt: '',
              workItems: [],
              epics: [],
              warnings: [],
            }),
          },
        },
        { provide: IssueService, useValue: issueService },
        { provide: Store, useValue: store },
      ],
    });
    service = TestBed.inject(CodexPlanningService);
  });

  it('provides the complete active local task catalog for sidebar chat', async () => {
    const localContext = await service.buildChatLocalContext();

    expect(localContext.projects).toEqual([{ id: 'project-1', title: 'Project' }]);
    expect(localContext.tasks).toEqual([
      jasmine.objectContaining({
        id: 'task-1',
        projectTitle: 'Project',
        created: 1_758_000_000_000,
        timeSpentMinutes: 30,
      }),
    ]);
  });

  it('keeps replan targets ahead of the task cap while retaining pending workload and priority', async () => {
    store.select.and.returnValue(of([]));
    const base = tasks$.value[0];
    tasks$.next(
      Array.from({ length: 501 }, (_, index) => ({
        ...base,
        id: `task-${index}`,
        title: `Task ${index}`,
        priority: 'high' as const,
      })),
    );
    const request = await service.buildRequest('week', '', false, 'today', ['task-500']);
    expect(request.tasks.length).toBe(500);
    expect(request.tasks[0].id).toBe('task-500');
    expect(request.tasks[0].priority).toBe(3);
    expect(request.tasks.some((task) => task.id === 'task-0')).toBeTrue();
    expect(request.days.length).toBe(7);
    expect(request.gitlabPortfolio.warnings.join(' ')).toContain(
      '1 open local tasks were omitted',
    );
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('does not apply the 500-task planning cap to the sidebar catalog', async () => {
    const baseTask = tasks$.value[0];
    tasks$.next(
      Array.from({ length: 501 }, (_, index) => ({
        ...baseTask,
        id: `task-${index}`,
        title: `Task ${index}`,
      })),
    );

    const localContext = await service.buildChatLocalContext();

    expect(localContext.tasks.length).toBe(501);
  });

  it('marks open local tasks done when their linked GitLab issue is closed', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
        issueProviderId: 'gitlab-1',
        issueLastSyncedValues: { state: 'open', labels: ['workflow::development'] },
      } as Task,
    ]);
    issueService.getById.and.resolveTo({ state: 'closed' } as never);

    const result = await service.reconcileClosedGitlabTasks();

    expect(result).toEqual({ checked: 1, completed: 1, failed: 0 });
    expect(taskService.update).toHaveBeenCalledOnceWith('task-1', {
      isDone: true,
      issueState: 'closed',
      issueLastSyncedValues: {
        state: 'closed',
        labels: ['workflow::development'],
      },
    });
  });

  it('does not complete tasks when GitLab still reports the issue open', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
        issueProviderId: 'gitlab-1',
      } as Task,
    ]);
    issueService.getById.and.resolveTo({ state: 'open' } as never);

    const result = await service.reconcileClosedGitlabTasks();

    expect(result).toEqual({ checked: 1, completed: 0, failed: 0 });
    expect(taskService.update).not.toHaveBeenCalled();
  });

  it('checks duplicate local links to the same GitLab issue only once', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
        issueProviderId: 'gitlab-1',
      } as Task,
      {
        ...tasks$.value[0],
        id: 'task-duplicate',
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
        issueProviderId: 'gitlab-1',
      } as Task,
    ]);
    issueService.getById.and.resolveTo({ state: 'closed' } as never);

    const result = await service.reconcileClosedGitlabTasks();

    expect(result).toEqual({ checked: 2, completed: 2, failed: 0 });
    expect(issueService.getById).toHaveBeenCalledTimes(1);
    expect(taskService.update).toHaveBeenCalledTimes(2);
  });

  it('isolates GitLab reconciliation failures so the inbox review can continue', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
        issueProviderId: 'gitlab-1',
      } as Task,
    ]);
    issueService.getById.and.rejectWith(new Error('GitLab unavailable'));

    const result = await service.reconcileClosedGitlabTasks();

    expect(result).toEqual({ checked: 1, completed: 0, failed: 1 });
    expect(taskService.update).not.toHaveBeenCalled();
  });

  it('creates a reviewed suggestion as external content', async () => {
    taskService.add.and.returnValue('task-created');

    const taskId = await service.createSuggestedTask({
      title: 'Email from @alex about #release',
      description: 'Reviewed email context',
      source: 'Outlook email',
      reason: 'A response is requested.',
      projectId: 'project-1',
      timeEstimateMinutes: 15,
      dueDay: '2026-09-22',
    });

    expect(taskId).toBe('task-created');
    expect(taskService.add).toHaveBeenCalledWith(
      'Email from @alex about #release',
      false,
      {
        projectId: 'project-1',
        notes: 'Reviewed email context',
        timeEstimate: 900_000,
        dueDay: '2026-09-22',
      },
      false,
      true,
    );
  });

  it('refuses to create an exact duplicate reviewed suggestion', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        title: 'Email from Alex about release',
        projectId: 'project-1',
      } as Task,
    ]);

    await expectAsync(
      service.createSuggestedTask({
        title: '  email FROM alex   about release ',
        description: 'Reviewed email context',
        source: 'Outlook email',
        reason: 'A response is requested.',
        projectId: 'project-1',
        timeEstimateMinutes: 15,
        dueDay: null,
      }),
    ).toBeRejectedWithError(/matching open task already exists/i);
    expect(taskService.add).not.toHaveBeenCalled();
  });

  it('applies only the reviewed Today task fields', async () => {
    const applied = await service.applyTaskUpdates([
      {
        taskId: 'task-1',
        taskTitle: 'Original title',
        reason: 'Make the next action clear.',
        title: 'Focused title',
        notes: 'Reviewed notes',
        timeEstimateMinutes: 30,
        deadlineDay: null,
        scheduleAction: 'keep',
        todayMembership: 'add',
      },
    ]);

    expect(applied).toBe(1);
    expect(taskService.update).toHaveBeenCalledWith('task-1', {
      title: 'Focused title',
      notes: 'Reviewed notes',
      timeEstimate: 1_800_000,
    });
    expect(store.dispatch).toHaveBeenCalledWith(
      jasmine.objectContaining({
        taskIds: ['task-1'],
        today: '2026-09-21',
      }),
    );
  });

  it('applies a reviewed unschedule action even outside Today membership', async () => {
    const applied = await service.applyTaskUpdates([
      {
        taskId: 'task-1',
        taskTitle: 'Original title',
        reason: 'The task is outside work hours.',
        title: null,
        notes: null,
        timeEstimateMinutes: null,
        deadlineDay: null,
        scheduleAction: 'unschedule',
        todayMembership: 'keep',
      },
    ]);

    expect(applied).toBe(1);
    expect(store.dispatch).toHaveBeenCalledWith(
      jasmine.objectContaining({ id: 'task-1' }),
    );
  });

  it('batch deletes only reviewed tasks that still match a retained duplicate', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        id: 'duplicate',
        title: 'Relay issue',
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
      } as Task,
      {
        ...tasks$.value[0],
        id: 'retained',
        title: 'Relay issue',
        issueType: 'GITLAB',
        issueId: 'odin/relay#12',
      } as Task,
      {
        ...tasks$.value[0],
        id: 'unrelated',
        title: 'Different issue',
        issueType: 'GITLAB',
        issueId: 'odin/relay#99',
      } as Task,
    ]);

    const deletion = {
      taskId: 'duplicate',
      taskTitle: 'Relay issue',
      retainedTaskId: 'retained',
      retainedTaskTitle: 'Relay issue',
      reason: 'Same GitLab issue.',
      timeSpentMinutes: 0,
      hasNotes: false,
      subTaskCount: 0,
    };
    const applied = await service.applyTaskDeletions([
      deletion,
      { ...deletion, taskId: 'unrelated' },
    ]);

    expect(applied).toBe(1);
    expect(taskService.removeMultipleTasks).toHaveBeenCalledOnceWith(['duplicate']);
  });

  it('revalidates repeating tasks as ineligible immediately before deletion', async () => {
    tasks$.next([
      {
        ...tasks$.value[0],
        id: 'repeat-occurrence',
        title: '#4 Administrative Time',
        issueType: 'GITLAB',
        issueId: 'group/team#4',
        repeatCfgId: 'administrative-time-repeat',
      } as Task,
      {
        ...tasks$.value[0],
        id: 'retained',
        title: '#4 Administrative Time',
        issueType: 'GITLAB',
        issueId: 'group/team#4',
      } as Task,
    ]);

    const applied = await service.applyTaskDeletions([
      {
        taskId: 'repeat-occurrence',
        taskTitle: '#4 Administrative Time',
        retainedTaskId: 'retained',
        retainedTaskTitle: '#4 Administrative Time',
        reason: 'Same GitLab issue.',
        timeSpentMinutes: 0,
        hasNotes: false,
        subTaskCount: 0,
      },
    ]);

    expect(applied).toBe(0);
    expect(taskService.removeMultipleTasks).not.toHaveBeenCalled();
  });
});
