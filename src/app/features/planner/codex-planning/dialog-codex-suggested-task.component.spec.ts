import { TestBed } from '@angular/core/testing';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideMockStore } from '@ngrx/store/testing';
import { TranslateModule } from '@ngx-translate/core';
import { DialogCodexSuggestedTaskComponent } from './dialog-codex-suggested-task.component';

describe('DialogCodexSuggestedTaskComponent', () => {
  const dialogRef = jasmine.createSpyObj<MatDialogRef<DialogCodexSuggestedTaskComponent>>(
    'MatDialogRef',
    ['close'],
  );

  beforeEach(async () => {
    dialogRef.close.calls.reset();
    await TestBed.configureTestingModule({
      imports: [
        DialogCodexSuggestedTaskComponent,
        NoopAnimationsModule,
        TranslateModule.forRoot(),
      ],
      providers: [
        provideNativeDateAdapter(),
        provideMockStore(),
        { provide: MatDialogRef, useValue: dialogRef },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            suggestion: {
              title: 'Reply to email',
              description: 'Original context',
              source: 'Outlook email',
              reason: 'A reply is requested.',
              projectId: 'project-1',
              timeEstimateMinutes: 15,
              dueDay: null,
            },
            projects: [
              {
                id: 'project-1',
                title: 'Project',
                createsGitlabIssue: true,
              },
            ],
          },
        },
      ],
    }).compileComponents();
  });

  it('returns the reviewed values when creating the task', () => {
    const component = TestBed.createComponent(
      DialogCodexSuggestedTaskComponent,
    ).componentInstance;
    component.title = '  Send release reply  ';
    component.description = '  Confirm Friday deployment.  ';
    component.timeEstimateMinutes = 20.4;
    component.dueDate = new Date(2026, 9, 9);

    component.create();

    expect(dialogRef.close).toHaveBeenCalledWith(
      jasmine.objectContaining({
        title: 'Send release reply',
        description: 'Confirm Friday deployment.',
        projectId: 'project-1',
        timeEstimateMinutes: 20,
        dueDay: '2026-10-09',
      }),
    );
  });

  it('initializes the date picker from the suggested due day', () => {
    const data = TestBed.inject(MAT_DIALOG_DATA);
    data.suggestion.dueDay = '2026-10-12';
    const datedComponent = TestBed.createComponent(
      DialogCodexSuggestedTaskComponent,
    ).componentInstance;

    expect(datedComponent.dueDate).toEqual(new Date(2026, 9, 12));
  });

  it('renders a calendar picker for the due day', () => {
    const fixture = TestBed.createComponent(DialogCodexSuggestedTaskComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('mat-datepicker-toggle')).not.toBeNull();
  });
});
