import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatFormField } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInput } from '@angular/material/input';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { T } from '../../t.const';
import { CodexChatService } from './codex-chat.service';
import {
  DialogCodexPlanningComponent,
  DialogCodexPlanningData,
} from '../planner/codex-planning/dialog-codex-planning.component';
import { CodexMessageContentComponent } from './codex-message-content/codex-message-content.component';

@Component({
  selector: 'codex-chat',
  templateUrl: './codex-chat.component.html',
  styleUrl: './codex-chat.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatButton,
    MatIconButton,
    MatFormField,
    MatIcon,
    MatInput,
    MatProgressSpinner,
    TranslatePipe,
    CodexMessageContentComponent,
  ],
})
export class CodexChatComponent {
  private readonly _matDialog = inject(MatDialog);
  private readonly _translateService = inject(TranslateService);
  readonly chat = inject(CodexChatService);
  readonly T = T;
  draft = '';

  async send(): Promise<void> {
    const message = this.draft.trim();
    if (!message || this.chat.isLoading()) {
      return;
    }
    this.draft = '';
    await this.chat.send(message);
  }

  async reviewWorkInbox(): Promise<void> {
    await this.chat.reviewWorkInbox(
      this._translateService.instant(T.F.PLANNER.CODEX.CHAT_REVIEW_WORK_INBOX_PROMPT),
    );
  }

  async openAgentRunCenter(): Promise<void> {
    const { DialogAgentRunCenterComponent } =
      await import('./agent-run-center/dialog-agent-run-center.component');
    this._matDialog.open(DialogAgentRunCenterComponent, {
      width: '1100px',
      maxWidth: '96vw',
      height: '92vh',
      disableClose: true,
    });
  }

  onComposerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void this.send();
    }
  }

  progressText(): string {
    const progress = this.chat.progress();
    if (!progress) return this._translateService.instant(T.F.PLANNER.CODEX.CHAT_WORKING);
    const isInboxReview = this.chat.activeWorkflow() === 'work-inbox-review';
    switch (progress.phase) {
      case 'reconciling':
        return this._translateService.instant(
          T.F.PLANNER.CODEX.CHAT_PROGRESS_RECONCILING,
        );
      case 'preparing':
        return this._translateService.instant(
          isInboxReview
            ? T.F.PLANNER.CODEX.CHAT_PROGRESS_PREPARING
            : T.F.PLANNER.CODEX.CHAT_PROGRESS_PREPARING_GENERIC,
        );
      case 'source':
        return this._translateService.instant(T.F.PLANNER.CODEX.CHAT_PROGRESS_SOURCE, {
          source: progress.source ?? 'connected source',
        });
      case 'analyzing':
        return this._translateService.instant(
          isInboxReview
            ? T.F.PLANNER.CODEX.CHAT_PROGRESS_ANALYZING
            : T.F.PLANNER.CODEX.CHAT_PROGRESS_ANALYZING_GENERIC,
        );
      case 'writing':
        return this._translateService.instant(
          isInboxReview
            ? T.F.PLANNER.CODEX.CHAT_PROGRESS_WRITING
            : T.F.PLANNER.CODEX.CHAT_PROGRESS_WRITING_GENERIC,
        );
    }
  }

  formatTokens(tokens: number): string {
    return new Intl.NumberFormat(undefined, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(tokens);
  }

  formatUsageWindow(minutes: number): string {
    if (minutes === 300) {
      return this._translateService.instant(T.F.PLANNER.CODEX.CHAT_USAGE_FIVE_HOUR);
    }
    if (minutes === 10_080) {
      return this._translateService.instant(T.F.PLANNER.CODEX.CHAT_USAGE_WEEKLY);
    }
    const hours = Math.round(minutes / 60);
    return this._translateService.instant(
      hours >= 48
        ? T.F.PLANNER.CODEX.CHAT_USAGE_DURATION_DAYS
        : T.F.PLANNER.CODEX.CHAT_USAGE_DURATION_HOURS,
      { count: hours >= 48 ? Math.round(hours / 24) : hours },
    );
  }

  formatUsageReset(timestampSeconds: number): string {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestampSeconds * 1000));
  }

  async reviewProposal(): Promise<void> {
    const proposal = this.chat.proposal();
    if (!proposal) {
      return;
    }
    const applied = await firstValueFrom(
      this._matDialog
        .open<DialogCodexPlanningComponent, DialogCodexPlanningData, number>(
          DialogCodexPlanningComponent,
          {
            width: '1200px',
            maxWidth: '96vw',
            height: '92vh',
            data: {
              mode: 'today',
              proposal,
              projects: this.chat.proposalProjects(),
            },
          },
        )
        .afterClosed(),
    );
    if (applied !== undefined) {
      this.chat.dismissProposal();
    }
  }
}
