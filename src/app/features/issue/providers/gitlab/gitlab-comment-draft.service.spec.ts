import { TranslateModule } from '@ngx-translate/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { IS_ELECTRON_TOKEN } from '../../../../app.constants';
import {
  CodexIssueCommentDraft,
  CodexIssueCommentRequest,
  CodexPlanningApi,
  CodexPlanningRequest,
} from '../../../../../../electron/shared-with-frontend/codex-planning.model';
import { GitlabCommentDraftService } from './gitlab-comment-draft.service';
import { GitlabApiService } from './gitlab-api/gitlab-api.service';
import { GitlabDiscussion } from './gitlab-api/gitlab-api-responses';
import { GitlabIssue } from './gitlab-issue.model';
import { IssueProviderService } from '../../issue-provider.service';
import { CodexPlanningService } from '../../../planner/codex-planning/codex-planning.service';
import { createTask } from '../../../tasks/task.test-helper';

describe('GitlabCommentDraftService', () => {
  const task = createTask({
    id: 'target',
    issueId: 'group/project#1',
    issueType: 'GITLAB',
    issueProviderId: 'provider',
    notes: 'Verified local work',
    isDone: true,
    timeSpent: 60000,
    priority: 3,
  });
  const result: CodexIssueCommentDraft = {
    comment: 'Draft',
    rationale: '',
    sources: [],
    warnings: [],
  };
  let previous: typeof window.ea;
  let api: jasmine.SpyObj<GitlabApiService>;
  let desktop: jasmine.SpyObj<CodexPlanningApi>;
  let planning: jasmine.SpyObj<CodexPlanningService>;
  let service: GitlabCommentDraftService;
  beforeEach(() => {
    api = jasmine.createSpyObj('gitlab', ['getById$', 'getIssueDiscussions$']);
    api.getById$.and.returnValue(
      of({
        html_url: 'https://gitlab.example/group/project/-/issues/1',
        title: 'Current title',
        body: 'Fresh description',
      } as GitlabIssue),
    );
    api.getIssueDiscussions$.and.returnValue(of([]));
    desktop = jasmine.createSpyObj('desktop', ['getAgentRuns', 'draftIssueComment']);
    desktop.getAgentRuns.and.resolveTo({ runs: [], repositories: [] });
    desktop.draftIssueComment.and.resolveTo(result);
    previous = window.ea;
    window.ea = { ...previous, codexPlanning: desktop };
    planning = jasmine.createSpyObj('planning', ['buildRequest']);
    planning.buildRequest.and.resolveTo({
      tasks: [],
      projects: [],
      days: [],
      gitlabPortfolio: { workItems: [], epics: [], warnings: [] },
    } as unknown as CodexPlanningRequest);
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        GitlabCommentDraftService,
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: GitlabApiService, useValue: api },
        {
          provide: IssueProviderService,
          useValue: { getCfgOnce$: () => of({ token: 'secret-never-in-prompt' }) },
        },
        { provide: CodexPlanningService, useValue: planning },
      ],
    });
    service = TestBed.inject(GitlabCommentDraftService);
  });
  afterEach(() => {
    window.ea = previous;
  });
  const sent = (): CodexIssueCommentRequest =>
    desktop.draftIssueComment.calls.mostRecent().args[0];
  it('includes fresh issue data, selected reply, completed-task notes and current portfolio without credentials', async () => {
    await service.draft(
      task,
      'Manual draft',
      'thread1',
      'request',
      new AbortController().signal,
    );
    expect(planning.buildRequest).toHaveBeenCalledWith('week', '', false, 'today', [
      'target',
    ]);
    expect(sent().issue.description).toBe('Fresh description');
    expect(sent().issue.replyTo).toBe('thread1');
    expect(sent().existingDraft).toBe('Manual draft');
    expect(sent().workEvidence[0]).toContain('Verified local work');
    expect(sent().workEvidence[0]).toContain('"priority":3');
    expect(JSON.stringify(sent())).not.toContain('secret-never-in-prompt');
  });
  it('retains an older selected reply thread alongside bounded recent discussion', async () => {
    const note = (id: number, threadId: string): GitlabDiscussion =>
      ({
        id: threadId,
        individual_note: false,
        notes: [
          {
            id,
            body: `note${id}`,
            created_at: String(id).padStart(4, '0'),
            author: { username: 'author' },
            system: false,
          },
        ],
      }) as unknown as GitlabDiscussion;
    api.getIssueDiscussions$.and.returnValue(
      of([
        note(1, 'selected'),
        ...Array.from({ length: 50 }, (_, index) => note(index + 2, `thread${index}`)),
      ]),
    );
    await service.draft(task, '', 'selected', 'request', new AbortController().signal);
    expect(sent().issue.comments.length).toBeLessThanOrEqual(40);
    expect(
      sent().issue.comments.some((comment) => comment.threadId === 'selected'),
    ).toBeTrue();
    expect(sent().warnings.length).toBeGreaterThan(0);
  });
  it('reports failed discussion and agent sources while retaining available evidence', async () => {
    api.getIssueDiscussions$.and.returnValue(throwError(() => new Error('offline')));
    desktop.getAgentRuns.and.rejectWith(new Error('offline'));
    await service.draft(task, '', null, 'request', new AbortController().signal);
    expect(sent().warnings.length).toBe(2);
    expect(sent().issue.comments).toEqual([]);
  });
  it('does not start a model request when cancelled while preparing context', async () => {
    const controller = new AbortController();
    planning.buildRequest.and.callFake(async () => {
      controller.abort();
      return {} as CodexPlanningRequest;
    });
    await expectAsync(
      service.draft(task, '', null, 'request', controller.signal),
    ).toBeRejected();
    expect(desktop.draftIssueComment).not.toHaveBeenCalled();
  });
});
