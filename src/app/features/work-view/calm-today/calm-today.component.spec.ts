import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { CalmTodayComponent } from './calm-today.component';
import { TaskService } from '../../tasks/task.service';
import { DEFAULT_TASK, TaskWithSubTasks } from '../../tasks/task.model';
import { FocusModeService } from '../../focus-mode/focus-mode.service';

describe('CalmTodayComponent', () => {
  const currentTaskId = signal<string | null>(null);
  let focus: jasmine.SpyObj<FocusModeService>;
  const task = (id: string, extra: Partial<TaskWithSubTasks> = {}): TaskWithSubTasks => ({
    ...DEFAULT_TASK,
    projectId: 'project',
    id,
    title: id,
    subTasks: [],
    ...extra,
  });
  beforeEach(() => {
    currentTaskId.set(null);
    focus = jasmine.createSpyObj('FocusModeService', [
      'tryStartSessionForTask',
      'openOverlay',
    ]);
    TestBed.configureTestingModule({
      imports: [CalmTodayComponent],
      providers: [
        {
          provide: TaskService,
          useValue: {
            currentTaskId,
            setCurrentId: jasmine.createSpy(),
            setSelectedId: jasmine.createSpy(),
          },
        },
        { provide: FocusModeService, useValue: focus },
      ],
    }).overrideComponent(CalmTodayComponent, { set: { template: '' } });
  });
  it('keeps the active task prominent and limits next choices without dropping deadlines', () => {
    const fixture = TestBed.createComponent(CalmTodayComponent);
    fixture.componentRef.setInput('today', '2026-10-28');
    fixture.componentRef.setInput('endOfDay', new Date('2026-10-29T00:00:00').getTime());
    fixture.componentRef.setInput('tasks', [
      task('one'),
      task('two'),
      task('three'),
      task('four', { deadlineDay: '2026-10-28' }),
    ]);
    currentTaskId.set('two');
    expect(fixture.componentInstance.now()!.id).toBe('two');
    expect(fixture.componentInstance.next().map((t) => t.id)).toEqual(['one', 'three']);
    expect(fixture.componentInstance.deadlines().map((t) => t.id)).toEqual(['four']);
  });
  it('resumes the active subtask instead of switching back to an earlier step', () => {
    const fixture = TestBed.createComponent(CalmTodayComponent);
    const parent = task('parent', { subTasks: [task('step-one'), task('step-two')] });
    fixture.componentRef.setInput('tasks', [parent]);
    currentTaskId.set('step-two');
    focus.tryStartSessionForTask.and.returnValue(true);
    fixture.componentInstance.startFocus();
    expect(focus.tryStartSessionForTask).toHaveBeenCalledWith(parent.subTasks[1]);
  });
});
