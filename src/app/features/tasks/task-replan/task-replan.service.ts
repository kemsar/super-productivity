import { computed, inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { DateService } from '../../../core/date/date.service';
import {
  selectTodayStr,
  selectStartOfNextDayDiffMs,
} from '../../../root-store/app-state/app-state.selectors';
import { selectAllTasksInActiveProjects } from '../store/task.selectors';
import { Task } from '../task.model';
import { isTaskOverdue } from '../util/is-task-overdue';
import { isTodayWithOffset } from '../../../util/is-today.util';
import { PlannerActions } from '../../planner/store/planner.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDbDateStr, isValidDBDateStr } from '../../../util/get-db-date-str';

export type TaskReplanScope = 'previous' | 'finish';
export interface TaskReplanChoice {
  task: Task;
  /** null removes the planned date, keeping the task in its project. */
  day: string | null;
}
export interface TaskReplanDialogData {
  tasks: Task[];
  scope: TaskReplanScope;
}

export const tasksNeedingReplan = (
  tasks: readonly Task[],
  today: string,
  offset: number,
  scope: TaskReplanScope,
): Task[] =>
  tasks.filter((task) => {
    if (task.isDone) return false;
    if (isTaskOverdue(task, today, offset)) return true;
    return (
      scope === 'finish' &&
      (task.dueWithTime
        ? new Date(task.dueWithTime).getTime() > 0 &&
          isTodayWithOffset(task.dueWithTime, today, offset)
        : !!task.dueDay && isValidDBDateStr(task.dueDay) && task.dueDay <= today)
    );
  });

@Injectable({ providedIn: 'root' })
export class TaskReplanService {
  private readonly _store = inject(Store);
  private readonly _dialog = inject(MatDialog);
  private readonly _date = inject(DateService);
  private readonly _tasks = this._store.selectSignal(selectAllTasksInActiveProjects);
  private readonly _today = this._store.selectSignal(selectTodayStr);
  private readonly _offset = this._store.selectSignal(selectStartOfNextDayDiffMs);
  readonly previousTasks = computed(() => this.candidates('previous'));
  private _review: Promise<boolean> | null = null;

  candidates(scope: TaskReplanScope): Task[] {
    return tasksNeedingReplan(
      this._tasks(),
      this._today() || this._date.todayStr(),
      this._offset() ?? this._date.getStartOfNextDayDiffMs(),
      scope,
    );
  }

  async open(scope: TaskReplanScope = 'previous'): Promise<boolean> {
    if (this._review) return (await this._review) && this.candidates(scope).length === 0;
    this._review = this._openReview(scope);
    try {
      return await this._review;
    } finally {
      this._review = null;
    }
  }

  private async _openReview(scope: TaskReplanScope): Promise<boolean> {
    const tasks = this.candidates(scope);
    if (!tasks.length) return true;
    const { DialogTaskReplanComponent } = await import('./dialog-task-replan.component');
    const applied = await firstValueFrom(
      this._dialog
        .open<
          InstanceType<typeof DialogTaskReplanComponent>,
          TaskReplanDialogData,
          boolean
        >(DialogTaskReplanComponent, {
          width: '620px',
          maxWidth: '96vw',
          maxHeight: '92vh',
          data: { tasks, scope },
        })
        .afterClosed(),
    );
    // A new/remote task may have arrived while the dialog was open. Never finish
    // the day on the strength of a now-stale "everything reviewed" result.
    return applied === true && this.candidates(scope).length === 0;
  }

  apply(choices: readonly TaskReplanChoice[], scope: TaskReplanScope): void {
    const today = this._date.todayStr();
    const minimum =
      scope === 'finish' ? getDbDateStr(this._date.getLogicalTomorrowMs()) : today;
    const current = new Map(this.candidates(scope).map((task) => [task.id, task]));
    const actions = choices.flatMap((choice) => {
      const task = current.get(choice.task.id);
      if (!task) return []; // Completed, archived or replanned elsewhere: leave it alone.
      if (
        task.dueDay !== choice.task.dueDay ||
        task.dueWithTime !== choice.task.dueWithTime
      ) {
        throw new Error(
          'Tasks changed while you were reviewing. Close and reopen the review.',
        );
      }
      if (choice.day !== null) {
        if (!isValidDBDateStr(choice.day) || choice.day < minimum) {
          throw new Error(
            'Choose today or a future day; finishing the day requires tomorrow or later.',
          );
        }
      }
      return [
        choice.day === null
          ? TaskSharedActions.unscheduleTask({ id: task.id, isSkipToast: true, today })
          : PlannerActions.planTaskForDay({ task, day: choice.day }),
      ];
    });
    // Each reviewed task is an independent scheduling choice. Reuse the existing
    // persistent actions and their reducer/effect semantics, with no new wire type.
    actions.forEach((action) => this._store.dispatch(action));
  }
}
