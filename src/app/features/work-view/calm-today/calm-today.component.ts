import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { DatePipe } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';
import { TaskWithSubTasks } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { FocusModeService } from '../../focus-mode/focus-mode.service';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { T } from '../../../t.const';
import { ScheduleFromCalendarEvent } from '../../schedule/schedule.model';

@Component({
  selector: 'calm-today',
  templateUrl: './calm-today.component.html',
  styleUrl: './calm-today.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButton, TranslatePipe, MsToStringPipe, DatePipe],
})
export class CalmTodayComponent {
  readonly tasks = input.required<ReadonlyArray<TaskWithSubTasks>>();
  readonly today = input.required<string>();
  readonly endOfDay = input.required<number>();
  readonly nextMeeting = input<ScheduleFromCalendarEvent | null>(null);
  readonly T = T;
  readonly taskService = inject(TaskService);
  private readonly _focus = inject(FocusModeService);
  readonly now = computed(() => {
    const tasks = this.tasks();
    const currentId = this.taskService.currentTaskId();
    return (
      tasks.find(
        (task) =>
          task.id === currentId || task.subTasks.some((child) => child.id === currentId),
      ) ?? tasks[0]
    );
  });
  readonly firstStep = computed(
    () =>
      this.now()?.subTasks.find(
        (task) => task.id === this.taskService.currentTaskId() && !task.isDone,
      ) ?? this.now()?.subTasks.find((task) => !task.isDone),
  );
  readonly next = computed(() =>
    this.tasks()
      .filter((task) => task.id !== this.now()?.id)
      .slice(0, 2),
  );
  // Keep today's and overdue deadlines visible when the full task list is collapsed.
  readonly deadlines = computed(() =>
    this.tasks()
      .flatMap((task) => [task, ...task.subTasks])
      .filter(
        (task) =>
          !task.isDone &&
          ((task.deadlineDay && this.today() && task.deadlineDay <= this.today()) ||
            (task.deadlineWithTime && task.deadlineWithTime <= this.endOfDay())),
      ),
  );

  startFocus(): void {
    const task = this.firstStep() ?? this.now();
    if (!task) return;
    if (!this._focus.tryStartSessionForTask(task)) {
      this.taskService.setCurrentId(task.id);
      this._focus.openOverlay();
    }
  }
}
