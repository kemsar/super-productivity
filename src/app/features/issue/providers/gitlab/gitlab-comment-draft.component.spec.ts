import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideMarkdown } from 'ngx-markdown';
import { TranslateModule } from '@ngx-translate/core';
import { provideHttpClient } from '@angular/common/http';
import { IS_ELECTRON_TOKEN } from '../../../../app.constants';
import {
  CodexIssueCommentDraft,
  CodexPlanningApi,
} from '../../../../../../electron/shared-with-frontend/codex-planning.model';
import { GitlabCommentDraftComponent } from './gitlab-comment-draft.component';
import { GitlabCommentDraftService } from './gitlab-comment-draft.service';
import { createTask } from '../../../tasks/task.test-helper';

describe('GitlabCommentDraftComponent', () => {
  const task = createTask({
    id: 'target',
    issueId: 'project#1',
    issueProviderId: 'provider',
  });
  const suggestion: CodexIssueCommentDraft = {
    comment: 'Proposed update',
    rationale: 'Work evidence',
    sources: [],
    warnings: ['No relevant Teams results'],
  };
  let service: jasmine.SpyObj<GitlabCommentDraftService>;
  let fixture: ComponentFixture<GitlabCommentDraftComponent>;
  let api: jasmine.SpyObj<CodexPlanningApi>;
  let previous: typeof window.ea;
  beforeEach(() => {
    service = jasmine.createSpyObj('draftService', ['draft']);
    service.draft.and.resolveTo(suggestion);
    api = jasmine.createSpyObj('codex', ['cancel', 'onChatProgress']);
    api.cancel.and.resolveTo();
    api.onChatProgress.and.returnValue(() => undefined);
    previous = window.ea;
    window.ea = { ...previous, codexPlanning: api };
    TestBed.configureTestingModule({
      imports: [GitlabCommentDraftComponent, TranslateModule.forRoot()],
      providers: [
        provideHttpClient(),
        provideMarkdown(),
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: GitlabCommentDraftService, useValue: service },
      ],
    });
    fixture = TestBed.createComponent(GitlabCommentDraftComponent);
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('draft', 'My own text');
    fixture.detectChanges();
  });
  afterEach(() => {
    fixture.destroy();
    window.ea = previous;
  });
  it('previews without changing the editor, then uses the draft only on explicit acceptance', async () => {
    const use = jasmine.createSpy('use');
    fixture.componentInstance.useDraft.subscribe(use);
    await fixture.componentInstance.generate();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(use).not.toHaveBeenCalled();
    expect(fixture.componentInstance.draft()).toBe('My own text');
    expect(fixture.nativeElement.textContent).toContain('Proposed update');
    expect(fixture.nativeElement.textContent).toContain('No relevant Teams results');
    fixture.componentInstance.accept();
    expect(use).toHaveBeenCalledOnceWith('Proposed update');
  });
  it('drops late results and cancels only this request when switching tasks', async () => {
    let resolve!: (result: CodexIssueCommentDraft) => void;
    service.draft.and.returnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = fixture.componentInstance.generate();
    const id = service.draft.calls.mostRecent().args[3];
    fixture.componentRef.setInput('task', { ...task, id: 'next', issueId: 'project#2' });
    fixture.detectChanges();
    expect(api.cancel).toHaveBeenCalledWith(id);
    resolve(suggestion);
    await pending;
    expect(fixture.componentInstance.result()).toBeNull();
    expect(fixture.componentInstance.draft()).toBe('My own text');
  });
  it('keeps manual edits made during generation until the user chooses Use draft', async () => {
    let resolve!: (result: CodexIssueCommentDraft) => void;
    service.draft.and.returnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = fixture.componentInstance.generate();
    fixture.componentRef.setInput('draft', 'Newer manual text');
    fixture.detectChanges();
    resolve(suggestion);
    await pending;
    expect(fixture.componentInstance.result()?.comment).toBe('Proposed update');
    expect(fixture.componentInstance.draft()).toBe('Newer manual text');
    expect(api.cancel).not.toHaveBeenCalled();
  });
  it('preserves the draft on failure and releases progress listeners', async () => {
    const unsubscribe = jasmine.createSpy('unsubscribe');
    api.onChatProgress.and.returnValue(unsubscribe);
    service.draft.and.rejectWith(new Error('Codex is busy'));
    await fixture.componentInstance.generate();
    expect(fixture.componentInstance.error()).toBe('Codex is busy');
    expect(fixture.componentInstance.draft()).toBe('My own text');
    expect(unsubscribe).toHaveBeenCalled();
  });
  it('cancels the current result when changing reply thread', async () => {
    await fixture.componentInstance.generate();
    fixture.componentRef.setInput('replyTo', 'thread2');
    fixture.detectChanges();
    expect(fixture.componentInstance.result()).toBeNull();
  });
});
