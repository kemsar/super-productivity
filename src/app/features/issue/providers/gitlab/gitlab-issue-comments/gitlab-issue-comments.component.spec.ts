import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideHttpClient } from '@angular/common/http';
import { TranslateModule } from '@ngx-translate/core';
import { provideMarkdown } from 'ngx-markdown';
import { of, Subject, throwError } from 'rxjs';
import { GitlabIssueCommentsComponent } from './gitlab-issue-comments.component';
import { GitlabApiService } from '../gitlab-api/gitlab-api.service';
import { IssueProviderService } from '../../../issue-provider.service';
import {
  GitlabDiscussion,
  GitlabOriginalComment,
} from '../gitlab-api/gitlab-api-responses';
import { createTask } from '../../../../tasks/task.test-helper';

describe('GitlabIssueCommentsComponent', () => {
  let api: jasmine.SpyObj<GitlabApiService>;
  const task = createTask({
    id: 'task-a',
    issueId: 'group/project#1',
    issueType: 'GITLAB',
    issueProviderId: 'provider-a',
  });
  const cfg = { token: 'fixture-token' };
  const note = (
    id: number,
    body = 'Existing comment',
    system = false,
  ): GitlabOriginalComment =>
    ({
      id,
      body,
      system,
      author: { name: 'Colleague', username: 'colleague' },
      created_at: '2026-11-10T12:00:00Z',
    }) as GitlabOriginalComment;
  const thread: GitlabDiscussion = {
    id: 'thread-a',
    individual_note: false,
    notes: [note(1)],
  };
  beforeEach(() => {
    api = jasmine.createSpyObj('gitlab', [
      'getIssueDiscussions$',
      'startIssueDiscussion$',
      'replyToIssueDiscussion$',
    ]);
    api.getIssueDiscussions$.and.returnValue(
      of([
        thread,
        { id: 'system', individual_note: true, notes: [note(2, 'System event', true)] },
      ]),
    );
    api.startIssueDiscussion$.and.returnValue(of({}));
    api.replyToIssueDiscussion$.and.returnValue(of({}));
    TestBed.configureTestingModule({
      imports: [GitlabIssueCommentsComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideMarkdown(),
        { provide: GitlabApiService, useValue: api },
        { provide: IssueProviderService, useValue: { getCfgOnce$: () => of(cfg) } },
      ],
    });
  });
  const setup = async (): Promise<ComponentFixture<GitlabIssueCommentsComponent>> => {
    const fixture = TestBed.createComponent(GitlabIssueCommentsComponent);
    fixture.componentRef.setInput('task', task);
    fixture.detectChanges();
    await fixture.whenStable();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };

  it('renders human discussion threads and posts a new comment only on explicit submission', async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    expect(component.threads().length).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('Existing comment');
    expect(fixture.nativeElement.textContent).not.toContain('System event');
    component.compose();
    component.setDraft('New comment');
    expect(api.startIssueDiscussion$).not.toHaveBeenCalled();
    await component.post();
    expect(api.startIssueDiscussion$).toHaveBeenCalledOnceWith(
      'group/project#1',
      'New comment',
      jasmine.objectContaining(cfg),
    );
    expect(component.editorOpen()).toBeFalse();
    expect(api.getIssueDiscussions$.calls.count()).toBe(2);
  });

  it('posts replies to the selected thread and keeps a failed draft for retry', async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    component.compose('thread-a');
    component.setDraft('My reply');
    api.replyToIssueDiscussion$.and.returnValue(throwError(() => new Error('offline')));
    await component.post();
    expect(api.replyToIssueDiscussion$).toHaveBeenCalledOnceWith(
      'group/project#1',
      'thread-a',
      'My reply',
      jasmine.objectContaining(cfg),
    );
    expect(component.postError()).toBeTrue();
    expect(component.draft()).toBe('My reply');
    component.editorOpen.set(false);
    component.compose('thread-a');
    expect(component.draft()).toBe('My reply');
    expect(api.startIssueDiscussion$).not.toHaveBeenCalled();
  });

  it('prevents double submission and does not clear the next task draft when the first post finishes', async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const response = new Subject<unknown>();
    api.startIssueDiscussion$.and.returnValue(response);
    component.compose();
    component.setDraft('For A');
    const pending = component.post();
    await Promise.resolve();
    await component.post();
    expect(api.startIssueDiscussion$.calls.count()).toBe(1);
    fixture.componentRef.setInput('task', {
      ...task,
      id: 'task-b',
      issueId: 'group/project#2',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    component.compose();
    component.setDraft('For B');
    response.next({});
    response.complete();
    await pending;
    expect(component.draft()).toBe('For B');
    expect(component.editorOpen()).toBeTrue();
    expect(api.startIssueDiscussion$.calls.mostRecent().args[0]).toBe('group/project#1');
  });

  it('ignores a late comments response after switching tasks', async () => {
    const delayed = new Subject<GitlabDiscussion[]>();
    api.getIssueDiscussions$.and.returnValues(
      delayed,
      of([{ ...thread, id: 'thread-b', notes: [note(3, 'For task B')] }]),
    );
    const fixture = await setup();
    fixture.componentRef.setInput('task', {
      ...task,
      id: 'task-b',
      issueId: 'group/project#2',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    delayed.next([thread]);
    delayed.complete();
    await fixture.whenStable();
    expect(fixture.componentInstance.threads()[0].id).toBe('thread-b');
  });
});
