import { TestBed } from '@angular/core/testing';
import {
  CodexChatLocalContext,
  CodexPlanningApi,
  CodexPlanningRequest,
} from '../../../../electron/shared-with-frontend/codex-planning.model';
import { CodexPlanningService } from '../planner/codex-planning/codex-planning.service';
import { CodexChatService } from './codex-chat.service';

describe('CodexChatService', () => {
  let originalEa: typeof window.ea | undefined;
  let api: jasmine.SpyObj<CodexPlanningApi>;
  let progressListener: Parameters<CodexPlanningApi['onChatProgress']>[0];
  let tokenUsageListener: Parameters<CodexPlanningApi['onChatTokenUsage']>[0];
  let planningService: jasmine.SpyObj<CodexPlanningService>;
  const context: CodexPlanningRequest = {
    mode: 'today',
    horizon: 'month',
    today: '2026-09-22',
    timeZone: 'America/Chicago',
    additionalInstructions: '',
    includeEmail: true,
    tasks: [],
    projects: [],
    days: [],
    gitlabPortfolio: {
      refreshedAt: '2026-09-22T12:00:00.000Z',
      workItems: [],
      epics: [],
      warnings: [],
    },
  };
  const localContext: CodexChatLocalContext = {
    capturedAt: '2026-09-22T12:00:00.000Z',
    projects: [{ id: 'project-relay', title: 'ODIN Relay' }],
    tasks: [],
  };
  const emptyProposal = {
    title: 'Answer',
    summary: 'Protect the first hour.',
    recommendations: [],
    taskUpdates: [],
    taskDeletions: [],
    suggestedTasks: [],
    warnings: [],
  };

  beforeEach(() => {
    originalEa = window.ea;
    api = jasmine.createSpyObj<CodexPlanningApi>('CodexPlanningApi', [
      'getStatus',
      'login',
      'createPlan',
      'refinePlan',
      'endSession',
      'getChatOptions',
      'sendChatMessage',
      'onChatProgress',
      'onChatTokenUsage',
      'resetChat',
      'cancel',
    ]);
    api.onChatProgress.and.callFake((listener) => {
      progressListener = listener;
      return () => {
        progressListener = () => undefined;
      };
    });
    api.onChatTokenUsage.and.callFake((listener) => {
      tokenUsageListener = listener;
    });
    api.getStatus.and.resolveTo({
      available: true,
      signedIn: true,
      accountLabel: 'user@example.com',
      emailAvailable: true,
      calendarAvailable: true,
      hiveMemoryAvailable: true,
      message: null,
    });
    api.sendChatMessage.and.resolveTo({
      message: 'Protect the first hour.',
      proposal: emptyProposal,
    });
    api.getChatOptions.and.resolveTo({
      models: [
        {
          id: 'gpt-fast',
          displayName: 'GPT Fast',
          description: 'Fast model',
          isDefault: true,
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [
            { id: 'low', description: 'Faster' },
            { id: 'medium', description: 'Balanced' },
          ],
        },
      ],
      modes: [
        { id: 'default', displayName: 'Default', model: null, reasoningEffort: null },
      ],
    });
    api.resetChat.and.resolveTo();
    planningService = jasmine.createSpyObj<CodexPlanningService>('CodexPlanningService', [
      'buildChatLocalContext',
      'buildRequest',
      'reconcileClosedGitlabTasks',
      'findDuplicateTaskDeletions',
    ]);
    planningService.buildChatLocalContext.and.resolveTo(localContext);
    planningService.buildRequest.and.resolveTo(context);
    planningService.reconcileClosedGitlabTasks.and.resolveTo({
      checked: 3,
      completed: 2,
      failed: 0,
    });
    planningService.findDuplicateTaskDeletions.and.resolveTo([]);
    window.ea = { codexPlanning: api } as unknown as typeof window.ea;
    TestBed.configureTestingModule({
      providers: [
        CodexChatService,
        { provide: CodexPlanningService, useValue: planningService },
      ],
    });
  });

  afterEach(() => {
    window.ea = originalEa as typeof window.ea;
  });

  it('keeps a multi-turn conversation in memory', async () => {
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();
    await service.send('How should I schedule focus time?');

    expect(api.sendChatMessage).toHaveBeenCalledOnceWith({
      message: 'How should I schedule focus time?',
      localContext,
      context,
      settings: {
        model: 'gpt-fast',
        mode: 'default',
        reasoningEffort: 'medium',
        contextMode: 'auto',
      },
    });
    expect(service.messages().map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'How should I schedule focus time?' },
      { role: 'assistant', text: 'Protect the first hour.' },
    ]);
  });

  it('keeps casual conversation lightweight in automatic context mode', async () => {
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();

    await service.send("How's it going?");

    expect(planningService.buildRequest).not.toHaveBeenCalled();
    expect(planningService.buildChatLocalContext).toHaveBeenCalled();
    expect(api.sendChatMessage).toHaveBeenCalledWith(
      jasmine.objectContaining({ localContext, context: null }),
    );
  });

  it('forces workspace context for the guided work inbox review', async () => {
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();

    await service.reviewWorkInbox('Review everything requiring my attention.');

    expect(planningService.reconcileClosedGitlabTasks).toHaveBeenCalled();
    expect(planningService.findDuplicateTaskDeletions).toHaveBeenCalled();
    expect(planningService.buildRequest).toHaveBeenCalled();
    expect(api.sendChatMessage).toHaveBeenCalledWith(
      jasmine.objectContaining({
        message: jasmine.stringContaining(
          'Checked 3 open linked local task(s).\n- Marked 2 complete',
        ),
        localContext,
        context,
        workflow: 'work-inbox-review',
      }),
    );
  });

  it('always includes locally proven duplicate cleanup in an inbox review', async () => {
    planningService.findDuplicateTaskDeletions.and.resolveTo([
      {
        taskId: 'duplicate',
        taskTitle: 'Same task',
        retainedTaskId: 'retained',
        retainedTaskTitle: 'Same task',
        reason: 'Same GitLab issue.',
        timeSpentMinutes: 0,
        hasNotes: false,
        subTaskCount: 0,
      },
    ]);
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();

    await service.reviewWorkInbox('Review everything requiring my attention.');

    expect(service.proposal()?.taskDeletions.map(({ taskId }) => taskId)).toEqual([
      'duplicate',
    ]);
  });

  it('shows safe live progress from the Codex turn while a review is running', () => {
    const service = TestBed.inject(CodexChatService);
    service.isLoading.set(true);

    progressListener({ phase: 'source', source: 'Microsoft Outlook Email' });

    expect(service.progress()).toEqual({
      phase: 'source',
      source: 'Microsoft Outlook Email',
    });
  });

  it('keeps the latest Codex token usage visible', () => {
    const service = TestBed.inject(CodexChatService);
    const usage = {
      totalTokens: 48_000,
      contextTokens: 18_000,
      contextWindow: 128_000,
      remainingContextTokens: 110_000,
      inputTokens: 15_000,
      cachedInputTokens: 4_000,
      outputTokens: 3_000,
      reasoningTokens: 2_000,
    };

    tokenUsageListener(usage);

    expect(service.tokenUsage()).toEqual(usage);
  });

  it('does not reconcile GitLab tasks for ordinary workspace chat', async () => {
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();

    await service.send('Review my GitLab priorities.');

    expect(planningService.reconcileClosedGitlabTasks).not.toHaveBeenCalled();
  });

  it('keeps proposed task and schedule changes for explicit review', async () => {
    api.sendChatMessage.and.resolveTo({
      message: 'I can move the task earlier.',
      proposal: {
        ...emptyProposal,
        recommendations: [
          {
            taskId: 'task-1',
            taskTitle: 'Focus task',
            scheduledDay: '2026-09-22',
            scheduledStart: '14:00',
            reason: 'Keep it inside work hours.',
            priority: 'high',
          },
        ],
      },
    });
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();

    await service.send('Move the 5pm task earlier');

    expect(service.proposal()?.recommendations.length).toBe(1);
  });

  it('keeps proposed duplicate deletions for explicit review', async () => {
    api.sendChatMessage.and.resolveTo({
      message: 'I found one duplicate to remove.',
      proposal: {
        ...emptyProposal,
        taskDeletions: [
          {
            taskId: 'duplicate',
            taskTitle: 'Relay task',
            retainedTaskId: 'original',
            retainedTaskTitle: 'Relay task',
            reason: 'Both copies link the same GitLab issue.',
            timeSpentMinutes: 0,
            hasNotes: false,
            subTaskCount: 0,
          },
        ],
      },
    });
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();

    await service.send('Delete the duplicate task');

    expect(planningService.buildRequest).toHaveBeenCalled();
    expect(service.proposal()?.taskDeletions.length).toBe(1);
  });

  it('clears both the local conversation and App Server thread', async () => {
    const service = TestBed.inject(CodexChatService);
    await service.refreshStatus();
    await service.send('Hello');

    await service.clear();

    expect(api.resetChat).toHaveBeenCalled();
    expect(service.messages()).toEqual([]);
  });
});
