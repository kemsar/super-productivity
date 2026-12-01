import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { GitlabAssignToMeService } from './gitlab-assign-to-me.service';
import { GitlabApiService } from './gitlab-api/gitlab-api.service';
import { GitlabGraphqlApiService } from './gitlab-api/gitlab-graphql-api.service';
import { GitlabIssue } from './gitlab-issue.model';
import { GitlabOriginalUser } from './gitlab-api/gitlab-api-responses';
import { IssueProviderService } from '../../issue-provider.service';
import { TaskService } from '../../../tasks/task.service';
import { createTask } from '../../../tasks/task.test-helper';

describe('GitlabAssignToMeService', () => {
  const task = createTask({
    id: 'target',
    issueType: 'GITLAB',
    issueId: 'old/project#12',
    issueProviderId: 'provider',
    issueAssigneeUsernames: [],
  });
  const cfg = {
    token: 'test-token',
    project: '123',
    isEnabled: true,
    filterUsername: null,
  };
  const issue = {
    html_url: 'https://gitlab.example/new/project/-/issues/12',
    assignees: [],
  } as unknown as GitlabIssue;
  let api: jasmine.SpyObj<GitlabApiService>;
  let graphql: jasmine.SpyObj<GitlabGraphqlApiService>;
  let tasks: jasmine.SpyObj<TaskService>;
  let service: GitlabAssignToMeService;
  beforeEach(() => {
    api = jasmine.createSpyObj('api', ['getById$', 'getCurrentUser$']);
    graphql = jasmine.createSpyObj('graphql', ['appendAssignee$']);
    tasks = jasmine.createSpyObj('tasks', ['update']);
    api.getById$.and.returnValue(of(issue));
    api.getCurrentUser$.and.returnValue(
      of({ username: 'me', id: 42 } as GitlabOriginalUser),
    );
    graphql.appendAssignee$.and.returnValue(of(['me']));
    TestBed.configureTestingModule({
      providers: [
        GitlabAssignToMeService,
        { provide: GitlabApiService, useValue: api },
        { provide: GitlabGraphqlApiService, useValue: graphql },
        { provide: TaskService, useValue: tasks },
        { provide: IssueProviderService, useValue: { getCfgOnce$: () => of(cfg) } },
      ],
    });
    service = TestBed.inject(GitlabAssignToMeService);
  });
  it('claims a fresh unassigned issue in its moved project and mirrors only confirmed assignees', async () => {
    expect(await service.assign(task)).toBe('assigned');
    expect(graphql.appendAssignee$).toHaveBeenCalledWith('new/project', '12', 'me', cfg);
    expect(tasks.update).toHaveBeenCalledOnceWith('target', {
      issueAssigneeUsernames: ['me'],
    });
  });
  it('refreshes stale unassigned evidence without replacing another assignee', async () => {
    api.getById$.and.returnValue(
      of({ ...issue, assignees: [{ username: 'colleague' } as GitlabOriginalUser] }),
    );
    expect(await service.assign(task)).toBe('already-assigned');
    expect(graphql.appendAssignee$).not.toHaveBeenCalled();
    expect(api.getCurrentUser$).not.toHaveBeenCalled();
    expect(tasks.update).toHaveBeenCalledWith('target', {
      issueAssigneeUsernames: ['colleague'],
    });
  });
  it('keeps concurrent assignees returned by the additive mutation', async () => {
    graphql.appendAssignee$.and.returnValue(of(['colleague', 'me']));
    await service.assign(task);
    expect(tasks.update).toHaveBeenCalledWith('target', {
      issueAssigneeUsernames: ['colleague', 'me'],
    });
  });
  it('does not claim success or update the snapshot on a failed remote write', async () => {
    graphql.appendAssignee$.and.returnValue(throwError(() => new Error('Forbidden')));
    await expectAsync(service.assign(task)).toBeRejected();
    expect(tasks.update).not.toHaveBeenCalled();
  });
  it('prevents overlapping writes across two visible buttons for the same issue', async () => {
    const response = new Subject<GitlabIssue>();
    api.getById$.and.returnValue(response);
    const first = service.assign(task);
    await expectAsync(service.assign(task)).toBeRejectedWithError(
      'Assignment already in progress',
    );
    await Promise.resolve();
    response.next(issue);
    response.complete();
    await first;
    expect(graphql.appendAssignee$).toHaveBeenCalledTimes(1);
  });
});
