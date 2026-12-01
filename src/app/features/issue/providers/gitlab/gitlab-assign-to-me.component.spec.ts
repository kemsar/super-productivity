import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { GitlabAssignToMeComponent } from './gitlab-assign-to-me.component';
import { GitlabAssignToMeService } from './gitlab-assign-to-me.service';
import { GitlabIssue } from './gitlab-issue.model';
import { createTask } from '../../../tasks/task.test-helper';

describe('GitlabAssignToMeComponent', () => {
  const task = createTask({
    id: 'target',
    issueId: 'group/repo#1',
    issueProviderId: 'provider',
    issueType: 'GITLAB',
    issueAssigneeUsernames: [],
  });
  const unassigned = { assignees: [], assignee: null } as unknown as GitlabIssue;
  let fixture: ComponentFixture<GitlabAssignToMeComponent>;
  let service: jasmine.SpyObj<GitlabAssignToMeService>;
  beforeEach(() => {
    service = jasmine.createSpyObj('assign', ['assign']);
    service.assign.and.resolveTo('assigned');
    TestBed.configureTestingModule({
      imports: [GitlabAssignToMeComponent, TranslateModule.forRoot()],
      providers: [{ provide: GitlabAssignToMeService, useValue: service }],
    });
    fixture = TestBed.createComponent(GitlabAssignToMeComponent);
    fixture.componentRef.setInput('task', task);
    fixture.detectChanges();
  });
  it('uses fresh issue data when an older task has no assignment snapshot', () => {
    fixture.componentRef.setInput('task', { ...task, issueAssigneeUsernames: undefined });
    fixture.detectChanges();
    expect(fixture.componentInstance.canAssign()).toBeFalse();
    fixture.componentRef.setInput('issue', unassigned);
    fixture.detectChanges();
    expect(fixture.componentInstance.canAssign()).toBeTrue();
  });
  it('hides the action when the fresh issue is assigned, even if the local snapshot is stale', () => {
    fixture.componentRef.setInput('issue', {
      assignees: [{ username: 'colleague' }],
    } as unknown as GitlabIssue);
    fixture.detectChanges();
    expect(fixture.componentInstance.canAssign()).toBeFalse();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
  });
  it('requests a parent refresh and hides the action after success, including a static dialog task', async () => {
    const changed = jasmine.createSpy('changed');
    fixture.componentInstance.assigned.subscribe(changed);
    await fixture.componentInstance.assign();
    fixture.detectChanges();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.canAssign()).toBeFalse();
    fixture.componentRef.setInput('task', { ...task, notes: 'Other local update' });
    fixture.detectChanges();
    expect(fixture.componentInstance.canAssign()).toBeFalse();
    await fixture.componentInstance.assign();
    expect(service.assign).toHaveBeenCalledTimes(1);
  });
  it('allows a retry after failure and keeps the action on the same issue', async () => {
    service.assign.and.rejectWith(new Error('offline'));
    await fixture.componentInstance.assign();
    expect(fixture.componentInstance.canAssign()).toBeTrue();
    expect(fixture.componentInstance.pending()).toBeFalse();
  });
  it("does not emit a late success into another task's details", async () => {
    let resolve!: (value: 'assigned') => void;
    service.assign.and.returnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const changed = jasmine.createSpy('changed');
    fixture.componentInstance.assigned.subscribe(changed);
    const pending = fixture.componentInstance.assign();
    fixture.componentRef.setInput('task', {
      ...task,
      id: 'next',
      issueId: 'group/repo#2',
    });
    fixture.detectChanges();
    resolve('assigned');
    await pending;
    expect(changed).not.toHaveBeenCalled();
    expect(fixture.componentInstance.canAssign()).toBeTrue();
  });
});
