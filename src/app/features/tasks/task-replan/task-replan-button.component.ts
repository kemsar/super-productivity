import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { TaskReplanScope, TaskReplanService } from './task-replan.service';

@Component({
  selector: 'task-replan-button',
  template: `@if (count()) {
    <button
      mat-stroked-button
      type="button"
      (click)="replan.open(scope())"
    >
      {{ T.F.TASK.REPLAN.TITLE | translate }} ({{ count() }})
    </button>
  }`,
  styleUrl: './task-replan-button.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButton, TranslatePipe],
})
export class TaskReplanButtonComponent {
  readonly scope = input<TaskReplanScope>('previous');
  readonly replan = inject(TaskReplanService);
  readonly count = computed(() => this.replan.candidates(this.scope()).length);
  readonly T = T;
}
