import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNativeDateAdapter } from '@angular/material/core';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { provideMockStore } from '@ngrx/store/testing';
import { OverlayContainer } from '@angular/cdk/overlay';
import { DateService } from '../../../core/date/date.service';
import { createTask } from '../task.test-helper';
import { DialogTaskReplanComponent } from './dialog-task-replan.component';
import { TaskReplanService } from './task-replan.service';
import { TaskReplanCodexService } from './task-replan-codex.service';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';

describe('DialogTaskReplanComponent', () => {
  const tasks = [
    createTask({ id: 'one', dueDay: '2026-10-27' }),
    createTask({ id: 'two', dueDay: '2026-10-27' }),
  ];
  let service: jasmine.SpyObj<TaskReplanService>;
  let ref: jasmine.SpyObj<MatDialogRef<DialogTaskReplanComponent, boolean>>;
  let codex: jasmine.SpyObj<TaskReplanCodexService>;
  beforeEach(() => {
    service = jasmine.createSpyObj('replan', ['apply']);
    ref = jasmine.createSpyObj('dialog', ['close']);
    codex = jasmine.createSpyObj('codex', ['suggest']);
    TestBed.configureTestingModule({
      imports: [DialogTaskReplanComponent, TranslateModule.forRoot()],
      providers: [
        provideNativeDateAdapter(),
        provideNoopAnimations(),
        provideMockStore(),
        DateService,
        { provide: TaskReplanService, useValue: service },
        { provide: TaskReplanCodexService, useValue: codex },
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: MatDialogRef, useValue: ref },
        { provide: MAT_DIALOG_DATA, useValue: { tasks, scope: 'previous' } },
      ],
    });
  });
  it('stages individual choices and cancellation leaves tasks unchanged', () => {
    const component = TestBed.createComponent(
      DialogTaskReplanComponent,
    ).componentInstance;
    component.choose('2026-10-29');
    expect(component.current().id).toBe('two');
    expect(component.ready()).toBeFalse();
    component.close();
    expect(service.apply).not.toHaveBeenCalled();
    expect(ref.close).toHaveBeenCalledWith(false);
  });
  it('bulk choice is explicit and all choices must be staged before applying', () => {
    const component = TestBed.createComponent(
      DialogTaskReplanComponent,
    ).componentInstance;
    component.apply();
    expect(service.apply).not.toHaveBeenCalled();
    component.useForRemaining = true;
    component.choose(null);
    expect(component.ready()).toBeTrue();
    component.apply();
    expect(service.apply).toHaveBeenCalledWith(
      tasks.map((task) => ({ task, day: null })),
      'previous',
    );
    expect(ref.close).toHaveBeenCalledWith(true);
  });
  it('opens a calendar popup for a custom day and keeps Apply disabled until review is complete', async () => {
    const fixture = TestBed.createComponent(DialogTaskReplanComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const apply = host.querySelector<HTMLButtonElement>(
      'mat-dialog-actions button:last-child',
    )!;
    expect(apply.disabled).toBeTrue();
    Array.from(host.querySelectorAll<HTMLButtonElement>('.destinations button'))
      .find((button) => button.textContent?.includes('PICK_DATE'))!
      .click();
    fixture.detectChanges();
    host.querySelector<HTMLButtonElement>('mat-datepicker-toggle button')!.click();
    await fixture.whenStable();
    expect(
      TestBed.inject(OverlayContainer)
        .getContainerElement()
        .querySelector('mat-calendar'),
    ).not.toBeNull();
    expect(service.apply).not.toHaveBeenCalled();
  });

  it('shows a suggestion and stages only that task even if the manual bulk option is checked', async () => {
    codex.suggest.and.resolveTo({
      suggestions: new Map([
        ['one', { day: '2026-10-30', reason: 'Tomorrow is full of meetings.' }],
      ]),
      summary: 'Protect tomorrow.',
      warnings: [],
    });
    const fixture = TestBed.createComponent(DialogTaskReplanComponent);
    const component = fixture.componentInstance;
    await component.askCodex();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Tomorrow is full of meetings.');
    expect(component.choices().size).toBe(0);
    expect(service.apply).not.toHaveBeenCalled();
    component.useForRemaining = true;
    (
      fixture.nativeElement.querySelector('.suggestion button') as HTMLButtonElement
    ).click();
    expect(component.choices().get('one')?.day).toBe('2026-10-30');
    expect(component.choices().has('two')).toBeFalse();
    expect(component.ready()).toBeFalse();
    expect(service.apply).not.toHaveBeenCalled();
  });

  it('keeps manual choices when Codex fails and ignores late results after cancellation', async () => {
    const component = TestBed.createComponent(
      DialogTaskReplanComponent,
    ).componentInstance;
    component.choose('2026-10-30');
    codex.suggest.and.rejectWith(new Error('Codex is busy.'));
    await component.askCodex();
    expect(component.error()).toBe('Codex is busy.');
    expect(component.choices().size).toBe(1);
    let resolve!: (value: Awaited<ReturnType<TaskReplanCodexService['suggest']>>) => void;
    codex.suggest.and.returnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = component.askCodex();
    component.cancelSuggestions();
    expect(codex.suggest.calls.mostRecent().args[2].aborted).toBeTrue();
    resolve({ suggestions: new Map(), summary: 'Late result', warnings: [] });
    await pending;
    expect(component.advice()).toBeNull();
    expect(component.choices().size).toBe(1);
  });
});
