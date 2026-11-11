import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { DialogCodexPlanningComponent } from './dialog-codex-planning.component';
import { CodexPlanningService } from './codex-planning.service';
import { SnackService } from '../../../core/snack/snack.service';
import { TranslateService } from '@ngx-translate/core';
import {
  CodexPlanningApi,
  CodexPlanningProposal,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';

describe('DialogCodexPlanningComponent', () => {
  let originalEa: typeof window.ea | undefined;
  let codexApi: jasmine.SpyObj<CodexPlanningApi>;

  const revisedProposal: CodexPlanningProposal = {
    title: 'Revised plan',
    summary: 'Tuesday afternoon is now open.',
    recommendations: [
      {
        taskId: 'task-1',
        taskTitle: 'Important task',
        scheduledDay: '2026-09-23',
        scheduledStart: '09:00',
        reason: 'This keeps Tuesday afternoon open.',
        priority: 'high',
      },
    ],
    taskUpdates: [],
    taskDeletions: [],
    suggestedTasks: [],
    warnings: [],
  };

  beforeEach(async () => {
    originalEa = window.ea;
    codexApi = jasmine.createSpyObj<CodexPlanningApi>('CodexPlanningApi', [
      'getStatus',
      'login',
      'createPlan',
      'refinePlan',
      'endSession',
      'cancel',
      'onChatProgress',
    ]);
    codexApi.getStatus.and.resolveTo({
      available: true,
      signedIn: true,
      accountLabel: 'user@example.com',
      emailAvailable: true,
      calendarAvailable: true,
      hiveMemoryAvailable: true,
      message: null,
    });
    codexApi.endSession.and.resolveTo();
    window.ea = { codexPlanning: codexApi } as unknown as typeof window.ea;

    await TestBed.configureTestingModule({
      imports: [DialogCodexPlanningComponent],
      providers: [
        { provide: TranslateService, useValue: { instant: (key: string) => key } },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
        {
          provide: CodexPlanningService,
          useValue: jasmine.createSpyObj('CodexPlanningService', [
            'buildRequest',
            'applyRecommendations',
            'applyTaskUpdates',
            'applyTaskDeletions',
            'createSuggestedTask',
          ]),
        },
        {
          provide: MatDialog,
          useValue: jasmine.createSpyObj('MatDialog', ['open']),
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
      ],
    })
      .overrideComponent(DialogCodexPlanningComponent, { set: { template: '' } })
      .compileComponents();
  });

  afterEach(() => {
    window.ea = originalEa as typeof window.ea;
  });

  it('keeps the planning session and replaces the proposal after feedback', async () => {
    codexApi.refinePlan.and.resolveTo({
      sessionId: 'session-1',
      proposal: revisedProposal,
    });
    const component = TestBed.createComponent(
      DialogCodexPlanningComponent,
    ).componentInstance;
    component.sessionId.set('session-1');
    component.feedback = 'Keep Tuesday afternoon open.';

    await component.sendFeedback();

    expect(codexApi.refinePlan).toHaveBeenCalledOnceWith({
      sessionId: 'session-1',
      feedback: 'Keep Tuesday afternoon open.',
    });
    expect(component.proposal()).toEqual(revisedProposal);
    expect(component.selectedTaskIds()).toEqual(new Set());
    component.reviewChange(true);
    expect(component.selectedTaskIds()).toEqual(new Set(['task-1']));
    expect(component.conversation()).toEqual([
      { role: 'user', text: 'Keep Tuesday afternoon open.' },
      { role: 'assistant', text: revisedProposal.summary },
    ]);
  });

  it('restores feedback when Codex cannot revise the plan', async () => {
    codexApi.refinePlan.and.rejectWith(new Error('Revision failed'));
    const component = TestBed.createComponent(
      DialogCodexPlanningComponent,
    ).componentInstance;
    component.sessionId.set('session-1');
    component.feedback = 'Try a different morning.';

    await component.sendFeedback();

    expect(component.feedback).toBe('Try a different morning.');
    expect(component.conversation()).toEqual([]);
    expect(component.error()).toBe('Revision failed');
  });

  it('applies selected duplicate deletions through the reviewed batch action', async () => {
    const planningService = TestBed.inject(
      CodexPlanningService,
    ) as jasmine.SpyObj<CodexPlanningService>;
    planningService.applyTaskUpdates.and.resolveTo(0);
    planningService.applyRecommendations.and.resolveTo(0);
    planningService.applyTaskDeletions.and.resolveTo(1);
    const component = TestBed.createComponent(
      DialogCodexPlanningComponent,
    ).componentInstance;
    const deletion = {
      taskId: 'duplicate',
      taskTitle: 'Relay task',
      retainedTaskId: 'original',
      retainedTaskTitle: 'Relay task',
      reason: 'Same GitLab issue.',
      timeSpentMinutes: 0,
      hasNotes: false,
      subTaskCount: 0,
    };
    component.proposal.set({
      ...revisedProposal,
      recommendations: [],
      taskDeletions: [deletion],
    });
    component.selectedTaskIds.set(new Set());
    component.selectedDeletionTaskIds.set(new Set(['duplicate']));

    await component.applyCleanup();

    expect(planningService.applyTaskDeletions).toHaveBeenCalledOnceWith([deletion]);
    expect(planningService.applyRecommendations).not.toHaveBeenCalled();
    expect(component.proposal()!.taskDeletions).toEqual([]);
  });

  it('keeps a skipped task unchanged and advances without selecting it', () => {
    const component = TestBed.createComponent(
      DialogCodexPlanningComponent,
    ).componentInstance;
    component.proposal.set(revisedProposal);
    component.reviewChange(false);
    expect(component.reviewIndex()).toBe(1);
    expect(component.selectedChangeCount()).toBe(0);
  });

  it('does not apply unreviewed changes through the primary action', async () => {
    const service = TestBed.inject(
      CodexPlanningService,
    ) as jasmine.SpyObj<CodexPlanningService>;
    const component = TestBed.createComponent(
      DialogCodexPlanningComponent,
    ).componentInstance;
    component.proposal.set(revisedProposal);
    await component.applyPlan();
    expect(service.applyRecommendations).not.toHaveBeenCalled();
  });
});
