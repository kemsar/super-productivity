import { TestBed } from '@angular/core/testing';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { DateService } from '../../../core/date/date.service';
import { CodexPlanningService } from '../../planner/codex-planning/codex-planning.service';
import {
  CodexPlanningRequest,
  CodexPlanningProposal,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { createTask } from '../task.test-helper';
import { TaskReplanCodexService } from './task-replan-codex.service';
import { TaskReplanChoice } from './task-replan.service';

describe('TaskReplanCodexService', () => {
  let originalEa: typeof window.ea;
  let planning: jasmine.SpyObj<CodexPlanningService>;
  let service: TaskReplanCodexService;
  let createPlan: jasmine.Spy;
  let cancel: jasmine.Spy;
  let unsubscribe: jasmine.Spy;
  const task = createTask({ id: 'target', dueDay: '2026-10-27' });
  const staged = createTask({ id: 'staged', dueDay: '2026-10-27' });
  const request = {
    mode: 'today',
    horizon: 'week',
    today: '2026-10-28',
    timeZone: 'America/Denver',
    additionalInstructions: '',
    includeEmail: false,
    tasks: [{ id: 'target' }, { id: 'staged' }, { id: 'pending' }],
    projects: [],
    days: [
      { date: '2026-10-28', plannedMinutes: 240 },
      { date: '2026-10-29', plannedMinutes: 300 },
    ],
    gitlabPortfolio: { workItems: [{ ref: 'pending-work' }], epics: [], warnings: [] },
  } as unknown as CodexPlanningRequest;
  const proposal: CodexPlanningProposal = {
    title: 'Replan',
    summary: 'Keep the full day protected.',
    recommendations: [],
    taskUpdates: [],
    taskDeletions: [],
    suggestedTasks: [],
    warnings: [],
  };

  beforeEach(() => {
    originalEa = window.ea;
    createPlan = jasmine
      .createSpy('createPlan')
      .and.resolveTo({ sessionId: '', proposal });
    cancel = jasmine.createSpy('cancel').and.resolveTo(undefined);
    unsubscribe = jasmine.createSpy('unsubscribe');
    window.ea = {
      codexPlanning: { createPlan, cancel, onChatProgress: () => unsubscribe },
    } as unknown as typeof window.ea;
    planning = jasmine.createSpyObj('planning', ['buildRequest']);
    planning.buildRequest.and.resolveTo(request);
    TestBed.configureTestingModule({
      providers: [
        TaskReplanCodexService,
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: CodexPlanningService, useValue: planning },
        {
          provide: DateService,
          useValue: {
            todayStr: () => '2026-10-28',
            getLogicalTomorrowMs: () => new Date(2026, 9, 29, 12).getTime(),
          },
        },
      ],
    });
    service = TestBed.inject(TaskReplanCodexService);
  });
  afterEach(() => {
    window.ea = originalEa;
  });

  it('uses the whole workload and staged choices, restricts changes to targets, and respects Finish day', async () => {
    createPlan.and.resolveTo({
      sessionId: '',
      proposal: {
        ...proposal,
        recommendations: [
          {
            taskId: 'pending',
            scheduledDay: '2026-10-29',
            scheduledStart: null,
            reason: 'Unrelated.',
          },
          {
            taskId: 'target',
            scheduledDay: '2026-10-28',
            scheduledStart: null,
            reason: 'Today is invalid when finishing.',
          },
          {
            taskId: 'target',
            scheduledDay: '2026-10-29',
            scheduledStart: null,
            reason: 'Fits the remaining time.',
          },
        ],
      },
    });
    const choices = new Map<string, TaskReplanChoice>([
      ['staged', { task: staged, day: '2026-10-29' }],
    ]);
    const result = await service.suggest(
      { tasks: [task, staged], scope: 'finish' },
      choices,
      new AbortController().signal,
      () => {},
    );
    expect(planning.buildRequest).toHaveBeenCalledWith('week', '', false, 'today', [
      'target',
      'staged',
    ]);
    const sent = createPlan.calls.mostRecent().args[0] as CodexPlanningRequest;
    expect(sent.tasks).toEqual(request.tasks);
    expect(sent.days).toEqual(request.days);
    expect(sent.gitlabPortfolio).toEqual(request.gitlabPortfolio);
    expect(sent.replan).toEqual(
      jasmine.objectContaining({
        taskIds: ['target'],
        earliestDay: '2026-10-29',
        stagedPlans: [{ taskId: 'staged', day: '2026-10-29' }],
      }),
    );
    expect([...result.suggestions.keys()]).toEqual(['target']);
    expect(result.suggestions.get('target')?.day).toBe('2026-10-29');
    expect(choices.size).toBe(1);
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('does not start a model turn when cancelled while gathering context', async () => {
    const controller = new AbortController();
    controller.abort();
    await expectAsync(
      service.suggest(
        { tasks: [task], scope: 'previous' },
        new Map(),
        controller.signal,
        () => {},
      ),
    ).toBeRejected();
    expect(createPlan).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('cancels only its own request and discards a result that arrives after stopping', async () => {
    let resolve!: (value: { sessionId: string; proposal: CodexPlanningProposal }) => void;
    createPlan.and.returnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const controller = new AbortController();
    const pending = service.suggest(
      { tasks: [task], scope: 'previous' },
      new Map(),
      controller.signal,
      () => {},
    );
    await Promise.resolve();
    const sent = createPlan.calls.mostRecent().args[0] as CodexPlanningRequest;
    controller.abort();
    expect(cancel).toHaveBeenCalledOnceWith(sent.replan!.requestId);
    resolve({ sessionId: '', proposal });
    await expectAsync(pending).toBeRejected();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
