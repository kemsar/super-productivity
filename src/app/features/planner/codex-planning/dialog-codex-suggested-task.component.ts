import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption } from '@angular/material/core';
import { MatSelect } from '@angular/material/select';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import {
  CodexPlanningProjectSnapshot,
  CodexPlanningSuggestedTask,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { DatePickerInputComponent } from '../../../ui/date-picker-input/date-picker-input.component';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { T } from '../../../t.const';

export interface DialogCodexSuggestedTaskData {
  suggestion: CodexPlanningSuggestedTask;
  projects: ReadonlyArray<CodexPlanningProjectSnapshot>;
}

@Component({
  selector: 'dialog-codex-suggested-task',
  templateUrl: './dialog-codex-suggested-task.component.html',
  styleUrl: './dialog-codex-suggested-task.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatButton,
    MatDialogActions,
    MatDialogContent,
    MatDialogTitle,
    MatFormField,
    MatInput,
    MatLabel,
    MatOption,
    MatSelect,
    TranslatePipe,
    DatePickerInputComponent,
  ],
})
export class DialogCodexSuggestedTaskComponent {
  private readonly _dialogRef =
    inject<MatDialogRef<DialogCodexSuggestedTaskComponent, CodexPlanningSuggestedTask>>(
      MatDialogRef,
    );
  readonly data = inject<DialogCodexSuggestedTaskData>(MAT_DIALOG_DATA);
  readonly T = T;

  title = this.data.suggestion.title;
  description = this.data.suggestion.description;
  projectId = this.data.suggestion.projectId ?? this.data.projects[0]?.id ?? null;
  timeEstimateMinutes = this.data.suggestion.timeEstimateMinutes;
  dueDate = this.data.suggestion.dueDay
    ? dateStrToUtcDate(this.data.suggestion.dueDay)
    : null;
  selectedProject = this.data.projects.find((project) => project.id === this.projectId);

  onProjectChange(projectId: string): void {
    this.projectId = projectId;
    this.selectedProject = this.data.projects.find((project) => project.id === projectId);
  }

  cancel(): void {
    this._dialogRef.close();
  }

  create(): void {
    const title = this.title.trim();
    if (!title || !this.projectId) {
      return;
    }
    this._dialogRef.close({
      ...this.data.suggestion,
      title,
      description: this.description.trim(),
      projectId: this.projectId,
      timeEstimateMinutes:
        this.timeEstimateMinutes === null
          ? null
          : Math.max(0, Math.round(this.timeEstimateMinutes)),
      dueDay:
        this.dueDate && !isNaN(this.dueDate.getTime())
          ? getDbDateStr(this.dueDate)
          : null,
    });
  }
}
