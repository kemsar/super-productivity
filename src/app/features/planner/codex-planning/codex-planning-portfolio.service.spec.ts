import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { IssueProviderGitlab } from '../../issue/issue.model';
import { GitlabApiService } from '../../issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { GitlabGraphqlApiService } from '../../issue/providers/gitlab/gitlab-api/gitlab-graphql-api.service';
import { GitlabIssue } from '../../issue/providers/gitlab/gitlab-issue.model';
import { CodexPlanningPortfolioService } from './codex-planning-portfolio.service';

describe('CodexPlanningPortfolioService', () => {
  let service: CodexPlanningPortfolioService;
  let api: jasmine.SpyObj<GitlabApiService>;
  let graphqlApi: jasmine.SpyObj<GitlabGraphqlApiService>;

  beforeEach(() => {
    api = jasmine.createSpyObj<GitlabApiService>('GitlabApiService', [
      'getPlanningIssues$',
      'getGroupEpics$',
      'getIssueLinks$',
    ]);
    api.getIssueLinks$.and.returnValue(of([]));
    api.getGroupEpics$.and.returnValue(of([]));
    graphqlApi = jasmine.createSpyObj<GitlabGraphqlApiService>(
      'GitlabGraphqlApiService',
      ['getGroupEpicWorkItems$'],
    );
    graphqlApi.getGroupEpicWorkItems$.and.returnValue(of([]));
    TestBed.configureTestingModule({
      providers: [
        CodexPlanningPortfolioService,
        { provide: GitlabApiService, useValue: api },
        { provide: GitlabGraphqlApiService, useValue: graphqlApi },
      ],
    });
    service = TestBed.inject(CodexPlanningPortfolioService);
  });

  it('includes unimported GitLab work and classifies ownership', async () => {
    const provider = {
      id: 'gitlab-1',
      issueProviderKey: 'GITLAB',
      isEnabled: true,
      token: 'secret',
      sourceMode: 'group',
      group: 'odin',
    } as IssueProviderGitlab;
    api.getPlanningIssues$.and.returnValue(
      of([
        {
          id: 'odin/auth#7',
          title: 'Rotate signing keys',
          body: null,
          url: 'https://gitlab.example/odin/auth/-/issues/7',
          state: 'open',
          labels: ['security', 'priority::1'],
          milestone: null,
          created_at: '2026-08-01T00:00:00Z',
          updated_at: '2026-09-20T00:00:00Z',
          due_date: '2026-09-30',
          weight: 3,
          assignees: [{ username: 'kevin' }],
          timeEstimateSeconds: 7_200,
          timeSpentSeconds: 1_800,
          workItemType: 'Issue',
        } as unknown as GitlabIssue,
      ]),
    );

    const portfolio = await service.buildPortfolio(
      [provider],
      [],
      new Map([['gitlab-1', 'Kevin']]),
    );

    expect(portfolio.workItems.length).toBe(1);
    expect(portfolio.workItems[0]).toEqual(
      jasmine.objectContaining({
        ref: 'odin/auth#7',
        ownership: 'mine',
        importedTaskId: null,
        timeEstimateMinutes: 120,
        timeSpentMinutes: 30,
        description: '',
      }),
    );
    expect(api.getPlanningIssues$).toHaveBeenCalledWith(provider);
    expect(graphqlApi.getGroupEpicWorkItems$).toHaveBeenCalledWith('odin', provider);
    expect(api.getGroupEpics$).not.toHaveBeenCalled();

    await service.buildPortfolio([provider], [], new Map([['gitlab-1', 'Kevin']]));

    expect(api.getPlanningIssues$).toHaveBeenCalledTimes(1);
    expect(graphqlApi.getGroupEpicWorkItems$).toHaveBeenCalledTimes(1);
    expect(api.getIssueLinks$).toHaveBeenCalledTimes(1);
  });
});
