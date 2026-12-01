import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { EMPTY, of } from 'rxjs';
import { AllTasksViewComponent } from './all-tasks-view.component';
import { AllTasksCustomViewsService } from './all-tasks-custom-views.service';
import { selectAllTasksWithSubTasks } from '../tasks/store/task.selectors';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectAllTagsWithoutMyDay } from '../tag/store/tag.reducer';
import { selectAll as selectAllIssueProviders } from '../issue/store/issue-provider.selectors';
import { TaskService } from '../tasks/task.service';
import { IssueProviderService } from '../issue/issue-provider.service';
import { GitlabApiService } from '../issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { DEFAULT_GITLAB_CFG } from '../issue/providers/gitlab/gitlab.const';
import { SnackService } from '../../core/snack/snack.service';
import { createTask } from '../tasks/task.test-helper';

describe('All Tasks assignment filters', () => {
  let store: MockStore;
  let api: jasmine.SpyObj<GitlabApiService>;
  const tasks = [
    { ...createTask({ id: 'local', title: 'Local' }), subTasks: [] },
    {
      ...createTask({
        id: 'mine',
        title: 'Mine',
        issueType: 'GITLAB',
        issueProviderId: 'gl',
        issueAssigneeUsernames: ['my-login'],
      }),
      subTasks: [],
    },
    {
      ...createTask({
        id: 'unassigned',
        title: 'Empty',
        issueType: 'GITLAB',
        issueProviderId: 'gl',
        issueAssigneeUsernames: [],
      }),
      subTasks: [],
    },
  ];
  const provider = {
    ...DEFAULT_GITLAB_CFG,
    id: 'gl',
    issueProviderKey: 'GITLAB' as const,
    token: 'fixture',
    filterUsername: 'not-my-login',
  };
  beforeEach(() => {
    api = jasmine.createSpyObj('GitlabApiService', ['getCurrentUser$']);
    api.getCurrentUser$.and.returnValue(
      of({
        id: 1,
        username: 'my-login',
        name: 'Me',
        state: 'active' as const,
        avatar_url: '',
        web_url: '',
      }),
    );
    TestBed.configureTestingModule({
      imports: [AllTasksViewComponent],
      providers: [
        provideMockStore({
          selectors: [
            { selector: selectAllTasksWithSubTasks, value: tasks },
            { selector: selectAllProjects, value: [] },
            { selector: selectAllTagsWithoutMyDay, value: [] },
            { selector: selectAllIssueProviders, value: [provider] },
          ],
        }),
        { provide: AllTasksCustomViewsService, useValue: { sortedViews: signal([]) } },
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap: of(convertToParamMap({})) },
        },
        { provide: Router, useValue: { navigate: jasmine.createSpy('navigate') } },
        { provide: MatDialog, useValue: {} },
        { provide: TaskService, useValue: {} },
        { provide: IssueProviderService, useValue: {} },
        { provide: GitlabApiService, useValue: api },
        { provide: SnackService, useValue: {} },
      ],
    }).overrideComponent(AllTasksViewComponent, { set: { template: '', imports: [] } });
    store = TestBed.inject(MockStore);
  });
  afterEach(() => store.resetSelectors());

  it('uses the authenticated account, counts and resets the filter, and avoids lookups for other filter changes', () => {
    const fixture = TestBed.createComponent(AllTasksViewComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    TestBed.tick();
    expect(api.getCurrentUser$).not.toHaveBeenCalled();
    component.setAssignmentFilter('mine');
    TestBed.tick();
    expect(component.visibleTasks().map((task) => task.id)).toEqual(['local', 'mine']);
    expect(component.activeFilterCount()).toBe(1);
    expect(api.getCurrentUser$).toHaveBeenCalledTimes(1);
    component.setSearchText('Mine');
    component.setDoneFilter('any');
    TestBed.tick();
    expect(component.visibleTasks().map((task) => task.id)).toEqual(['mine']);
    expect(api.getCurrentUser$).toHaveBeenCalledTimes(1);
    component.resetFilter();
    TestBed.tick();
    expect(component.visibleTasks().length).toBe(3);
    expect(component.activeFilterCount()).toBe(0);
  });

  it('does not need account access for Unassigned and excludes local tasks', () => {
    const fixture = TestBed.createComponent(AllTasksViewComponent);
    fixture.componentInstance.setAssignmentFilter('unassigned');
    TestBed.tick();
    expect(fixture.componentInstance.visibleTasks().map((task) => task.id)).toEqual([
      'unassigned',
    ]);
    expect(api.getCurrentUser$).not.toHaveBeenCalled();
  });

  it('finishes loading when the GitLab adapter returns EMPTY and keeps local tasks available', () => {
    api.getCurrentUser$.and.returnValue(EMPTY);
    const fixture = TestBed.createComponent(AllTasksViewComponent);
    fixture.componentInstance.setAssignmentFilter('mine');
    TestBed.tick();
    expect(fixture.componentInstance.assignmentAccounts().loading).toBeFalse();
    expect(fixture.componentInstance.assignmentAccounts().failed).toBeTrue();
    expect(fixture.componentInstance.visibleTasks().map((task) => task.id)).toEqual([
      'local',
    ]);
  });
});
