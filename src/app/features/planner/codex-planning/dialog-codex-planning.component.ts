import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import {
  CodexPlanningHorizon,
  CodexPlanningMode,
  CodexPlanningProjectSnapshot,
  CodexPlanningProposal,
  CodexPlanningStatus,
  CodexPlanningSuggestedTask,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { T } from '../../../t.const';
import { CodexPlanningService } from './codex-planning.service';
import { SnackService } from '../../../core/snack/snack.service';
import { firstValueFrom } from 'rxjs';
import {
  DialogCodexSuggestedTaskComponent,
  DialogCodexSuggestedTaskData,
} from './dialog-codex-suggested-task.component';
import { CodexMessageContentComponent } from '../../codex-chat/codex-message-content/codex-message-content.component';

export interface DialogCodexPlanningData {
  mode?: CodexPlanningMode;
  proposal?: CodexPlanningProposal;
  projects?: ReadonlyArray<CodexPlanningProjectSnapshot>;
}

interface PlanningConversationMessage {
  role: 'user' | 'assistant';
  text: string;
}

@Component({
  selector: 'dialog-codex-planning',
  templateUrl: './dialog-codex-planning.component.html',
  styleUrl: './dialog-codex-planning.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    MatCheckbox,
    MatDialogActions,
    MatDialogContent,
    MatDialogTitle,
    MatFormField,
    MatInput,
    MatLabel,
    MatProgressSpinner,
    TranslatePipe,
    CodexMessageContentComponent,
  ],
})
export class DialogCodexPlanningComponent {
  private readonly _dialogRef =
    inject<MatDialogRef<DialogCodexPlanningComponent, number>>(MatDialogRef);
  private readonly _planningService = inject(CodexPlanningService);
  private readonly _snackService = inject(SnackService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _data = inject<DialogCodexPlanningData | null>(MAT_DIALOG_DATA, {
    optional: true,
  });

  readonly T = T;
  readonly status = signal<CodexPlanningStatus | null>(null);
  readonly isLoading = signal(false);
  readonly error = signal<string | null>(null);
  readonly proposal = signal<CodexPlanningProposal | null>(this._data?.proposal ?? null);
  readonly selectedTaskIds = signal<ReadonlySet<string>>(
    new Set(this._data?.proposal?.recommendations.map(({ taskId }) => taskId)),
  );
  readonly selectedUpdateTaskIds = signal<ReadonlySet<string>>(
    new Set(this._data?.proposal?.taskUpdates.map(({ taskId }) => taskId)),
  );
  readonly selectedDeletionTaskIds = signal<ReadonlySet<string>>(
    new Set(this._data?.proposal?.taskDeletions.map(({ taskId }) => taskId)),
  );
  readonly createdSuggestionKeys = signal<ReadonlySet<string>>(new Set());
  readonly availableProjects = signal<ReadonlyArray<CodexPlanningProjectSnapshot>>(
    this._data?.projects ?? [],
  );
  readonly conversation = signal<ReadonlyArray<PlanningConversationMessage>>(
    this._data?.proposal
      ? [{ role: 'assistant', text: this._data.proposal.summary }]
      : [],
  );
  readonly sessionId = signal<string | null>(null);

  horizon: CodexPlanningHorizon = 'day';
  additionalInstructions = '';
  includeEmail = false;
  feedback = '';
  readonly mode: CodexPlanningMode = this._data?.mode ?? 'planner';
  readonly isTodayMode = this.mode === 'today';
  readonly isExternalProposal = this._data?.proposal !== undefined;

  constructor() {
    void this.refreshStatus();
  }

  async refreshStatus(): Promise<void> {
    this.error.set(null);
    this.status.set(await window.ea.codexPlanning.getStatus());
  }

  async login(): Promise<void> {
    this.isLoading.set(true);
    this.error.set(null);
    try {
      const result = await window.ea.codexPlanning.login();
      if (!result.success) {
        this.error.set(result.message ?? 'ChatGPT sign-in failed.');
        return;
      }
      await this.refreshStatus();
    } finally {
      this.isLoading.set(false);
    }
  }

  async createPlan(): Promise<void> {
    this.isLoading.set(true);
    this.error.set(null);
    this.proposal.set(null);
    try {
      const request = await this._planningService.buildRequest(
        this.isTodayMode ? 'week' : this.horizon,
        this.additionalInstructions.trim(),
        this.includeEmail,
        this.mode,
      );
      this.availableProjects.set(request.projects);
      const result = await window.ea.codexPlanning.createPlan(request);
      this.sessionId.set(result.sessionId);
      this._setProposal(result.proposal);
      this.conversation.set([
        ...(this.additionalInstructions.trim()
          ? [{ role: 'user' as const, text: this.additionalInstructions.trim() }]
          : []),
        { role: 'assistant', text: result.proposal.summary },
      ]);
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'Codex could not create a plan.',
      );
    } finally {
      this.isLoading.set(false);
    }
  }

  async sendFeedback(): Promise<void> {
    const sessionId = this.sessionId();
    const feedback = this.feedback.trim();
    if (!sessionId || !feedback || this.isLoading()) {
      return;
    }
    this.isLoading.set(true);
    this.error.set(null);
    this.feedback = '';
    this.conversation.update((messages) => [
      ...messages,
      { role: 'user', text: feedback },
    ]);
    try {
      const result = await window.ea.codexPlanning.refinePlan({ sessionId, feedback });
      this._setProposal(result.proposal);
      this.conversation.update((messages) => [
        ...messages,
        { role: 'assistant', text: result.proposal.summary },
      ]);
    } catch (error) {
      this.feedback = feedback;
      this.conversation.update((messages) => messages.slice(0, -1));
      this.error.set(
        error instanceof Error ? error.message : 'Codex could not update the plan.',
      );
    } finally {
      this.isLoading.set(false);
    }
  }

  async startOver(): Promise<void> {
    await this._endSession();
    this.proposal.set(null);
    this.selectedTaskIds.set(new Set());
    this.selectedUpdateTaskIds.set(new Set());
    this.selectedDeletionTaskIds.set(new Set());
    this.createdSuggestionKeys.set(new Set());
    this.conversation.set([]);
    this.feedback = '';
    this.error.set(null);
  }

  toggleTask(taskId: string, selected: boolean): void {
    const taskIds = new Set(this.selectedTaskIds());
    if (selected) {
      taskIds.add(taskId);
    } else {
      taskIds.delete(taskId);
    }
    this.selectedTaskIds.set(taskIds);
  }

  toggleTaskUpdate(taskId: string, selected: boolean): void {
    const taskIds = new Set(this.selectedUpdateTaskIds());
    if (selected) {
      taskIds.add(taskId);
    } else {
      taskIds.delete(taskId);
    }
    this.selectedUpdateTaskIds.set(taskIds);
  }

  toggleTaskDeletion(taskId: string, selected: boolean): void {
    const taskIds = new Set(this.selectedDeletionTaskIds());
    if (selected) {
      taskIds.add(taskId);
    } else {
      taskIds.delete(taskId);
    }
    this.selectedDeletionTaskIds.set(taskIds);
  }

  async reviewAndCreateTask(suggestion: CodexPlanningSuggestedTask): Promise<void> {
    const result = await firstValueFrom(
      this._matDialog
        .open<
          DialogCodexSuggestedTaskComponent,
          DialogCodexSuggestedTaskData,
          CodexPlanningSuggestedTask
        >(DialogCodexSuggestedTaskComponent, {
          width: '560px',
          maxWidth: '95vw',
          data: {
            suggestion,
            projects: this.availableProjects(),
          },
        })
        .afterClosed(),
    );
    if (!result) {
      return;
    }
    try {
      await this._planningService.createSuggestedTask(result);
      const key = this.suggestionKey(suggestion);
      this.createdSuggestionKeys.update((keys) => new Set([...keys, key]));
      this._snackService.open({
        msg: T.F.PLANNER.CODEX.TASK_CREATED,
        type: 'SUCCESS',
      });
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'The task could not be created.',
      );
    }
  }

  suggestionKey(suggestion: CodexPlanningSuggestedTask): string {
    return `${suggestion.title}\u0000${suggestion.source}`;
  }

  async applyPlan(): Promise<void> {
    const proposal = this.proposal();
    if (!proposal) {
      return;
    }
    this.isLoading.set(true);
    this.error.set(null);
    try {
      const selected = proposal.recommendations.filter((recommendation) =>
        this.selectedTaskIds().has(recommendation.taskId),
      );
      const selectedUpdates = proposal.taskUpdates.filter((update) =>
        this.selectedUpdateTaskIds().has(update.taskId),
      );
      const selectedDeletions = proposal.taskDeletions.filter((deletion) =>
        this.selectedDeletionTaskIds().has(deletion.taskId),
      );
      const updated = await this._planningService.applyTaskUpdates(selectedUpdates);
      const scheduled = await this._planningService.applyRecommendations(selected);
      const deleted = await this._planningService.applyTaskDeletions(selectedDeletions);
      const applied = updated + scheduled + deleted;
      if (applied) {
        this._snackService.open({
          msg: T.F.PLANNER.CODEX.APPLIED,
          translateParams: { count: applied },
          type: 'SUCCESS',
        });
      }
      await this._endSession();
      this._dialogRef.close(applied);
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'The plan could not be applied.',
      );
      this.isLoading.set(false);
    }
  }

  async cancelGeneration(): Promise<void> {
    await window.ea.codexPlanning.cancel();
    this.close();
  }

  close(): void {
    void this._endSession();
    this._dialogRef.close();
  }

  private _setProposal(proposal: CodexPlanningProposal): void {
    this.proposal.set(proposal);
    this.selectedTaskIds.set(
      new Set(proposal.recommendations.map((recommendation) => recommendation.taskId)),
    );
    this.selectedUpdateTaskIds.set(
      new Set(proposal.taskUpdates.map((update) => update.taskId)),
    );
    this.selectedDeletionTaskIds.set(
      new Set(proposal.taskDeletions.map((deletion) => deletion.taskId)),
    );
  }

  private async _endSession(): Promise<void> {
    const sessionId = this.sessionId();
    this.sessionId.set(null);
    if (sessionId) {
      await window.ea.codexPlanning.endSession(sessionId);
    }
  }
}
