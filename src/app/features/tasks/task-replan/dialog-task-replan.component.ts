import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DatePickerInputComponent } from '../../../ui/date-picker-input/date-picker-input.component';
import { DateService } from '../../../core/date/date.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { T } from '../../../t.const';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { CodexChatProgressUpdate } from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { TaskReplanAdvice, TaskReplanCodexService } from './task-replan-codex.service';
import {
  TaskReplanChoice,
  TaskReplanDialogData,
  TaskReplanService,
} from './task-replan.service';

@Component({
  selector: 'dialog-task-replan',
  templateUrl: './dialog-task-replan.component.html',
  styleUrl: './dialog-task-replan.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    FormsModule,
    MatButton,
    MatCheckbox,
    MatDialogActions,
    MatDialogContent,
    MatDialogTitle,
    TranslatePipe,
    DatePickerInputComponent,
    MsToStringPipe,
  ],
})
export class DialogTaskReplanComponent {
  readonly data = inject<TaskReplanDialogData>(MAT_DIALOG_DATA);
  private readonly _ref = inject(MatDialogRef<DialogTaskReplanComponent, boolean>);
  private readonly _replan = inject(TaskReplanService);
  private readonly _codex = inject(TaskReplanCodexService);
  private readonly _translate = inject(TranslateService);
  readonly isCodexAvailable = inject(IS_ELECTRON_TOKEN);
  readonly date = inject(DateService);
  readonly T = T;
  readonly index = signal(0);
  readonly choices = signal<ReadonlyMap<string, TaskReplanChoice>>(new Map());
  readonly current = computed(() => this.data.tasks[this.index()]);
  readonly ready = computed(() => this.choices().size === this.data.tasks.length);
  readonly error = signal<string | null>(null);
  readonly advice = signal<TaskReplanAdvice | null>(null);
  readonly suggestion = computed(() =>
    this.advice()?.suggestions.get(this.current()?.id),
  );
  readonly isSuggesting = signal(false);
  readonly progress = signal<CodexChatProgressUpdate | null>(null);
  readonly progressText = computed(() => {
    const progress = this.progress();
    const keys = T.F.PLANNER.CODEX;
    if (progress?.phase === 'source')
      return this._translate.instant(keys.CHAT_PROGRESS_SOURCE, {
        source: progress.source,
      });
    if (progress?.phase === 'analyzing')
      return this._translate.instant(T.F.TASK.REPLAN.AI_ANALYZING);
    if (progress?.phase === 'writing')
      return this._translate.instant(T.F.TASK.REPLAN.AI_WRITING);
    return this._translate.instant(T.F.TASK.REPLAN.AI_PREPARING);
  });
  private _request: AbortController | null = null;
  useForRemaining = false;
  isPickingDate = false;
  pickedDate: Date | null = null;
  readonly minimumDay =
    this.data.scope === 'finish'
      ? getDbDateStr(this.date.getLogicalTomorrowMs())
      : this.date.todayStr();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancelSuggestions());
  }

  async askCodex(): Promise<void> {
    if (this.isSuggesting()) return;
    const request = new AbortController();
    this._request = request;
    this.isSuggesting.set(true);
    this.error.set(null);
    this.progress.set(null);
    try {
      const advice = await this._codex.suggest(
        this.data,
        this.choices(),
        request.signal,
        (progress) => {
          if (this._request === request) this.progress.set(progress);
        },
      );
      if (this._request === request) this.advice.set(advice);
    } catch (error) {
      if (this._request === request && !request.signal.aborted)
        this.error.set(
          error instanceof Error
            ? error.message
            : this._translate.instant(T.F.TASK.REPLAN.AI_ERROR),
        );
    } finally {
      if (this._request === request) {
        this._request = null;
        this.isSuggesting.set(false);
      }
    }
  }

  cancelSuggestions(): void {
    this._request?.abort();
    this._request = null;
    this.isSuggesting.set(false);
  }

  useSuggestion(): void {
    const suggestion = this.suggestion();
    if (suggestion) this.choose(suggestion.day, false);
  }

  choose(day: string | null, useForRemaining = this.useForRemaining): void {
    const task = this.current();
    if (!task) return;
    const choices = new Map(this.choices());
    const targets = useForRemaining ? this.data.tasks.slice(this.index()) : [task];
    targets.forEach((target) => choices.set(target.id, { task: target, day }));
    this.choices.set(choices);
    this.index.set(useForRemaining ? this.data.tasks.length : this.index() + 1);
    this.useForRemaining = false;
    this.isPickingDate = false;
    this.pickedDate = null;
  }

  chooseDate(): void {
    if (this.pickedDate && Number.isFinite(this.pickedDate.getTime()))
      this.choose(getDbDateStr(this.pickedDate));
  }

  tomorrow(): string {
    return getDbDateStr(this.date.getLogicalTomorrowMs());
  }

  apply(): void {
    if (!this.ready()) return;
    this.cancelSuggestions();
    this.error.set(null);
    try {
      this._replan.apply([...this.choices().values()], this.data.scope);
      this._ref.close(true);
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'The review could not be applied.',
      );
    }
  }

  close(): void {
    this.cancelSuggestions();
    this._ref.close(false);
  }
}
