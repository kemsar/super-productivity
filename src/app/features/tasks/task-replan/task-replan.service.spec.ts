import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Action, ActionReducer } from '@ngrx/store';
import { of } from 'rxjs';
import { DateService } from '../../../core/date/date.service';
import {
  selectTodayStr,
  selectStartOfNextDayDiffMs,
} from '../../../root-store/app-state/app-state.selectors';
import { appStateFeatureKey } from '../../../root-store/app-state/app-state.reducer';
import { selectAllTasksInActiveProjects } from '../store/task.selectors';
import { Task } from '../task.model';
import { createTask } from '../task.test-helper';
import { RootState } from '../../../root-store/root-state';
import { taskReducer } from '../store/task.reducer';
import { plannerSharedMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/planner-shared.reducer';
import { taskSharedSchedulingMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-scheduling.reducer';
import { createBaseState } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TaskReplanService, tasksNeedingReplan } from './task-replan.service';

describe('TaskReplanService', () => {
  const today = '2026-10-28';
  const task = (id: string, fields: Partial<Task> = {}): Task =>
    createTask({ id, projectId: 'project1', dueDay: '2026-10-27', ...fields });
  let store: MockStore;
  let service: TaskReplanService;
  let state: RootState;
  let dispatch: jasmine.Spy;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        TaskReplanService,
        DateService,
        { provide: MatDialog, useValue: { open: jasmine.createSpy() } },
        provideMockStore({
          selectors: [
            { selector: selectAllTasksInActiveProjects, value: [] },
            { selector: selectTodayStr, value: today },
            { selector: selectStartOfNextDayDiffMs, value: 0 },
          ],
        }),
      ],
    });
    store = TestBed.inject(MockStore);
    const date = TestBed.inject(DateService);
    spyOn(date, 'todayStr').and.returnValue(today);
    spyOn(date, 'getLogicalTomorrowMs').and.returnValue(
      new Date('2026-10-29T12:00:00').getTime(),
    );
    service = TestBed.inject(TaskReplanService);
    state = createBaseState();
    state[appStateFeatureKey] = { ...state[appStateFeatureKey], todayStr: today };
    const base: ActionReducer<RootState, Action> = (current, action) => ({
      ...current!,
      tasks: taskReducer(current!.tasks, action),
    });
    const reducer = plannerSharedMetaReducer(taskSharedSchedulingMetaReducer(base));
    dispatch = spyOn(store, 'dispatch').and.callFake((action: Action) => {
      state = reducer(state, action);
      store.overrideSelector(
        selectAllTasksInActiveProjects,
        Object.values(state.tasks.entities) as Task[],
      );
      store.refreshState();
      return undefined as never;
    });
  });
  afterEach(() => store.resetSelectors());
  const load = (tasks: Task[]): void => {
    state.tasks = {
      ...state.tasks,
      ids: tasks.map((t) => t.id),
      entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
    };
    store.overrideSelector(selectAllTasksInActiveProjects, tasks);
    store.refreshState();
  };

  it('finds old plans and includes today only for finishing; future recurring instances stay out', () => {
    const tasks = [
      task('old'),
      task('today', { dueDay: today }),
      task('future-repeat', { dueDay: '2026-10-29', repeatCfgId: 'repeat' }),
      task('done', { isDone: true }),
    ];
    expect(tasksNeedingReplan(tasks, today, 0, 'previous').map((t) => t.id)).toEqual([
      'old',
    ]);
    expect(tasksNeedingReplan(tasks, today, 0, 'finish').map((t) => t.id)).toEqual([
      'old',
      'today',
    ]);
  });

  it('uses logical-day boundaries for timed tasks', () => {
    const early = task('early', {
      dueDay: undefined,
      dueWithTime: new Date('2026-10-28T02:00:00').getTime(),
    });
    expect(tasksNeedingReplan([early], today, 4 * 3600000, 'previous').length).toBe(1);
    expect(tasksNeedingReplan([early], today, 0, 'previous').length).toBe(0);
  });

  it('includes old automatically parked Today tasks when finishing the day', () => {
    const parked = task('parked', { _dueDayAutoSetOnToday: true });
    expect(tasksNeedingReplan([parked], today, 0, 'previous')).toEqual([]);
    expect(tasksNeedingReplan([parked], today, 0, 'finish')).toEqual([parked]);
  });

  it('keeps the day open when another unfinished task arrives during a review', async () => {
    const original = task('original');
    load([original]);
    const open = TestBed.inject(MatDialog).open as jasmine.Spy;
    open.and.callFake(() => {
      service.apply([{ task: original, day: '2026-10-29' }], 'finish');
      load([state.tasks.entities.original!, task('arrived')]);
      return { afterClosed: () => of(true) } as never;
    });
    expect(await service.open('finish')).toBeFalse();
    expect(service.candidates('finish').map((t) => t.id)).toEqual(['arrived']);
  });

  it('applies real scheduling reducers while preserving tracked time, deadlines, recurrence and linkage', () => {
    const original = task('tracked', {
      notes: 'Keep notes',
      timeSpent: 60000,
      timeSpentOnDay: { ['2026-10-27']: 60000 },
      deadlineDay: '2026-10-26',
      repeatCfgId: 'administrative',
      issueId: 'cu/project#1',
      priority: 3,
    });
    load([original]);
    service.apply([{ task: original, day: today }], 'previous');
    const updated = state.tasks.entities[original.id]!;
    expect(updated.dueDay).toBe(today);
    expect(updated.timeSpentOnDay).toEqual(original.timeSpentOnDay);
    expect(updated.timeSpent).toBe(original.timeSpent);
    expect(updated.notes).toBe(original.notes);
    expect(updated.deadlineDay).toBe(original.deadlineDay);
    expect(updated.repeatCfgId).toBe(original.repeatCfgId);
    expect(updated.issueId).toBe(original.issueId);
    expect(updated.priority).toBe(3);
    expect(service.previousTasks()).toEqual([]);
  });

  it('removes only the planned date when returning a task to unscheduled work', () => {
    const original = task('unscheduled', { deadlineDay: today, timeSpent: 90000 });
    load([original]);
    service.apply([{ task: original, day: null }], 'previous');
    const updated = state.tasks.entities[original.id]!;
    expect(updated.dueDay).toBeUndefined();
    expect(updated.dueWithTime).toBeUndefined();
    expect(updated.deadlineDay).toBe(today);
    expect(updated.timeSpent).toBe(90000);
    expect(updated.projectId).toBe('project1');
    expect(service.previousTasks()).toEqual([]);
  });

  it('validates every choice before changing any task and refuses finishing into today', () => {
    const tasks = [task('one'), task('two')];
    load(tasks);
    expect(() =>
      service.apply(
        [
          { task: tasks[0], day: '2026-10-29' },
          { task: tasks[1], day: today },
        ],
        'finish',
      ),
    ).toThrowError(/tomorrow or later/);
    expect(dispatch).not.toHaveBeenCalled();
    expect(state.tasks.entities.one!.dueDay).toBe('2026-10-27');
  });

  it('does not overwrite remote scheduling changes or resurrect completed tasks', () => {
    const original = task('changed');
    load([{ ...original, dueDay: '2026-10-25' }]);
    expect(() =>
      service.apply([{ task: original, day: today }], 'previous'),
    ).toThrowError(/Tasks changed/);
    expect(dispatch).not.toHaveBeenCalled();
    load([{ ...original, isDone: true }]);
    service.apply([{ task: original, day: today }], 'previous');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
