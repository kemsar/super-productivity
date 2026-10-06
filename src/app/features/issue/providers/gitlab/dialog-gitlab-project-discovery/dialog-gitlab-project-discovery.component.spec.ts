import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { DialogGitlabProjectDiscoveryComponent } from './dialog-gitlab-project-discovery.component';

describe('DialogGitlabProjectDiscoveryComponent', () => {
  let fixture: ComponentFixture<DialogGitlabProjectDiscoveryComponent>;
  let component: DialogGitlabProjectDiscoveryComponent;
  let dialogRef: jasmine.SpyObj<MatDialogRef<DialogGitlabProjectDiscoveryComponent>>;

  beforeEach(async () => {
    dialogRef = jasmine.createSpyObj('MatDialogRef', ['close']);
    await TestBed.configureTestingModule({
      imports: [
        DialogGitlabProjectDiscoveryComponent,
        NoopAnimationsModule,
        TranslateModule.forRoot(),
      ],
      providers: [
        { provide: MatDialogRef, useValue: dialogRef },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            group: 'odin',
            candidates: [
              {
                project: { id: 1, name: 'one', fullPath: 'odin/one' },
                existingProject: null,
              },
              {
                project: { id: 2, name: 'two', fullPath: 'odin/two' },
                existingProject: { id: 'existing-two', title: 'Two' },
              },
            ],
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DialogGitlabProjectDiscoveryComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('selects all discovered projects by default', () => {
    expect(component.selectedPaths).toEqual(new Set(['odin/one', 'odin/two']));
  });

  it('returns only the selected paths with the requested action', () => {
    component.setSelected('odin/two', false);

    component.submit('import');

    expect(dialogRef.close).toHaveBeenCalledWith({
      action: 'import',
      projectPaths: ['odin/one'],
    });
  });

  it('shows whether each project will be created or linked', () => {
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('F.GITLAB.PROJECT_DISCOVERY.CREATE_NEW');
    expect(text).toContain('F.GITLAB.PROJECT_DISCOVERY.LINK_EXISTING');
    expect(component.data.candidates[1].existingProject?.title).toBe('Two');
  });
});
