import { Component, input, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DialogCodexPlanningComponent } from './dialog-codex-planning.component';
import { CodexPlanningService } from './codex-planning.service';
import { CodexMessageContentComponent } from '../../codex-chat/codex-message-content/codex-message-content.component';
import { SnackService } from '../../../core/snack/snack.service';
import { CodexPlanningProposal } from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { TaskReplanButtonComponent } from '../../tasks/task-replan/task-replan-button.component';

@Pipe({ name: 'translate' })
class TranslateStub implements PipeTransform {
  transform(key: string): string {
    return key;
  }
}
@Component({ selector: 'codex-message-content', template: '{{ content() }}' })
class MessageStub {
  readonly content = input.required<string>();
}
@Component({ selector: 'task-replan-button', template: '' })
class ReplanButtonStub {}

describe('Calm planning review template', () => {
  it('allows one explicit change without applying unread suggestions or duplicate cleanup', async () => {
    const originalEa = window.ea;
    const recommendation = (
      id: string,
    ): CodexPlanningProposal['recommendations'][number] => ({
      taskId: id,
      taskTitle: id,
      scheduledDay: '2026-10-28',
      scheduledStart: '10:30',
      priority: 'high' as const,
      reason: 'Prepare before the meeting.',
    });
    const proposal: CodexPlanningProposal = {
      title: 'Today',
      summary: 'Prepare for the review.',
      recommendations: [recommendation('First task'), recommendation('Second task')],
      taskUpdates: [],
      taskDeletions: [
        {
          taskId: 'duplicate',
          taskTitle: 'Duplicate',
          retainedTaskId: 'original',
          retainedTaskTitle: 'Original',
          reason: 'Same issue.',
          timeSpentMinutes: 0,
          subTaskCount: 0,
          hasNotes: false,
        },
      ],
      suggestedTasks: [],
      warnings: [],
    };
    const status = {
      available: true,
      signedIn: true,
      calendarAvailable: true,
      emailAvailable: true,
      hiveMemoryAvailable: true,
      accountLabel: 'Example',
      message: null,
    };
    window.ea = {
      codexPlanning: { getStatus: async () => status, onChatProgress: () => () => {} },
    } as unknown as typeof window.ea;
    const service = jasmine.createSpyObj<CodexPlanningService>('planning', [
      'applyTaskUpdates',
      'applyRecommendations',
      'applyTaskDeletions',
    ]);
    service.applyTaskUpdates.and.resolveTo(0);
    service.applyRecommendations.and.resolveTo(1);
    try {
      await TestBed.configureTestingModule({
        imports: [DialogCodexPlanningComponent],
        providers: [
          provideNoopAnimations(),
          { provide: MAT_DIALOG_DATA, useValue: { mode: 'today', proposal } },
          { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
          { provide: MatDialog, useValue: { open: jasmine.createSpy('open') } },
          { provide: TranslateService, useValue: { instant: (key: string) => key } },
          { provide: CodexPlanningService, useValue: service },
          { provide: SnackService, useValue: { open: jasmine.createSpy('snack') } },
        ],
      })
        .overrideComponent(DialogCodexPlanningComponent, {
          remove: {
            imports: [
              TranslatePipe,
              CodexMessageContentComponent,
              TaskReplanButtonComponent,
            ],
          },
          add: { imports: [TranslateStub, MessageStub, ReplanButtonStub] },
        })
        .compileComponents();
      const fixture = TestBed.createComponent(DialogCodexPlanningComponent);
      await fixture.whenStable();
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelectorAll('.change-review .recommendation').length).toBe(1);
      expect(host.querySelector('.recommendation')!.textContent).toContain('First task');
      expect(
        (host.querySelector('.conversation') as HTMLDetailsElement).open,
      ).toBeFalse();
      expect(
        (host.querySelector('.cleanup-review input') as HTMLInputElement).checked,
      ).toBeFalse();
      (host.querySelector('.review-actions button') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(host.querySelector('.recommendation')!.textContent).toContain('Second task');
      const apply = Array.from(
        host.querySelectorAll<HTMLButtonElement>('mat-dialog-actions button'),
      ).find((button) => button.textContent?.includes('F.PLANNER.CODEX.APPLY_SELECTED'))!;
      expect(apply.disabled).toBeFalse();
      apply.click();
      await fixture.whenStable();
      expect(service.applyRecommendations).toHaveBeenCalledOnceWith([
        proposal.recommendations[0],
      ]);
      expect(service.applyTaskDeletions).not.toHaveBeenCalled();
    } finally {
      window.ea = originalEa;
    }
  });
});
