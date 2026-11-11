import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { LocalRestApiQuickAddService } from './local-rest-api-quick-add.service';
import { TagService } from '../tag/tag.service';
import { selectEnabledIssueProviders } from '../issue/store/issue-provider.selectors';
import { DEFAULT_GITLAB_CFG } from '../issue/providers/gitlab/gitlab.const';
import { IssueProviderGitlab } from '../issue/issue.model';

describe('LocalRestApiQuickAddService v20 compatibility', () => {
  let service: LocalRestApiQuickAddService;
  let store: MockStore;
  let addTag: jasmine.Spy;
  beforeEach(() => {
    addTag = jasmine.createSpy('addTag').and.returnValue('new-tag');
    TestBed.configureTestingModule({
      providers: [
        LocalRestApiQuickAddService,
        provideMockStore({
          selectors: [{ selector: selectEnabledIssueProviders, value: [] }],
        }),
        {
          provide: TagService,
          useValue: { tags: () => [{ id: 'work-tag', title: 'Work' }], addTag },
        },
      ],
    });
    store = TestBed.inject(MockStore);
    service = TestBed.inject(LocalRestApiQuickAddService);
  });
  afterEach(() => store.resetSelectors());

  it('resolves overlay labels locally without duplicating existing tags or mutating the input', async () => {
    const fields = { projectId: 'local-project', tagIds: ['work-tag'] };
    const result = await service.resolve('Prepare report #Work #New', fields, false);
    expect(result.title).toBe('Prepare report');
    expect(result.fields.tagIds).toEqual(['work-tag', 'new-tag']);
    expect(fields.tagIds).toEqual(['work-tag']);
    expect(addTag).toHaveBeenCalledTimes(1);
  });

  it('leaves GitLab label creation to the owning provider for mapped project trees', async () => {
    store.overrideSelector(selectEnabledIssueProviders, [
      {
        ...DEFAULT_GITLAB_CFG,
        id: 'gl',
        issueProviderKey: 'GITLAB',
        isEnabled: true,
        token: 'fixture',
        isAutoCreateIssues: true,
        treeImportMapping: { repo: { spProjectId: 'mapped' } },
      } as unknown as IssueProviderGitlab,
    ]);
    store.refreshState();
    const result = await service.resolve(
      'Prepare report #Work',
      { projectId: 'mapped' },
      false,
    );
    expect(result.title).toBe('Prepare report #Work');
    expect(addTag).not.toHaveBeenCalled();
  });

  it('preserves a literal title and does not synthesize tags for explicit ignore-short-syntax input', async () => {
    const result = await service.resolve('Keep #New literally', {}, true);
    expect(result.title).toBe('Keep #New literally');
    expect(addTag).not.toHaveBeenCalled();
  });
});
