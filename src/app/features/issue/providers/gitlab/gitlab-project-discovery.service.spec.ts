import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { of } from 'rxjs';
import { SnackService } from '../../../../core/snack/snack.service';
import { DEFAULT_PROJECT } from '../../../project/project.const';
import { Project } from '../../../project/project.model';
import { ProjectService } from '../../../project/project.service';
import { IssueProviderGitlab } from '../../issue.model';
import { IssueProviderActions } from '../../store/issue-provider.actions';
import { DEFAULT_GITLAB_CFG } from './gitlab.const';
import {
  classifyGitlabProjectDiscoveryCandidates,
  GitlabProjectDiscoveryService,
  isGitlabTreeDiscoveryProvider,
} from './gitlab-project-discovery.service';
import { GitlabTreeImportService } from './gitlab-tree-import.service';

const makeProvider = (
  overrides: Partial<IssueProviderGitlab> = {},
): IssueProviderGitlab => ({
  ...DEFAULT_GITLAB_CFG,
  id: 'gitlab-provider',
  issueProviderKey: 'GITLAB',
  isEnabled: true,
  sourceMode: 'group',
  group: 'odin',
  token: 'token',
  treeImportFolderMapping: { odin: 'folder-id' },
  ...overrides,
});

const makeProject = (id: string, title: string): Project =>
  ({
    ...DEFAULT_PROJECT,
    id,
    title,
    taskIds: [],
    backlogTaskIds: [],
    noteIds: [],
  }) satisfies Project;

describe('GitlabProjectDiscoveryService', () => {
  let service: GitlabProjectDiscoveryService;
  let treeImport: jasmine.SpyObj<GitlabTreeImportService>;
  let snack: jasmine.SpyObj<SnackService>;
  let dialog: jasmine.SpyObj<MatDialog>;
  let store: jasmine.SpyObj<Store>;
  let projectService: Pick<ProjectService, 'list$'>;

  beforeEach(() => {
    treeImport = jasmine.createSpyObj<GitlabTreeImportService>(
      'GitlabTreeImportService',
      ['adoptMappedProjectTasks', 'discoverUnmappedProjects', 'importTree'],
    );
    treeImport.adoptMappedProjectTasks.and.resolveTo();
    snack = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    dialog = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    store = jasmine.createSpyObj<Store>('Store', ['select', 'dispatch']);
    projectService = { list$: of([]) };

    TestBed.configureTestingModule({
      providers: [
        GitlabProjectDiscoveryService,
        { provide: GitlabTreeImportService, useValue: treeImport },
        { provide: SnackService, useValue: snack },
        { provide: MatDialog, useValue: dialog },
        { provide: Store, useValue: store },
        { provide: ProjectService, useValue: projectService },
      ],
    });
    service = TestBed.inject(GitlabProjectDiscoveryService);
  });

  it('only enables discovery after a group provider has generated a tree', () => {
    expect(isGitlabTreeDiscoveryProvider(makeProvider())).toBeTrue();
    expect(
      isGitlabTreeDiscoveryProvider(
        makeProvider({
          treeImportFolderMapping: undefined,
          treeImportMapping: undefined,
        }),
      ),
    ).toBeFalse();
    expect(isGitlabTreeDiscoveryProvider(makeProvider({ isEnabled: false }))).toBeFalse();
  });

  it('announces all newly discovered projects in one review notification', async () => {
    const provider = makeProvider({
      treeImportMapping: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'odin/relay': { spProjectId: 'relay-sp', gitlabProjectId: 55 },
      },
    });
    treeImport.discoverUnmappedProjects.and.resolveTo({
      projects: [
        { id: 10, fullPath: 'odin/new-project', name: 'new-project' },
        { id: 11, fullPath: 'odin/another-project', name: 'another-project' },
      ],
    });

    await service.checkProviders([provider]);

    expect(treeImport.adoptMappedProjectTasks).toHaveBeenCalledOnceWith(provider.id, {
      ['odin/relay']: 'relay-sp',
    });
    expect(snack.open).toHaveBeenCalledTimes(1);
    const params = snack.open.calls.mostRecent().args[0];
    expect(typeof params).not.toBe('string');
    if (typeof params !== 'string') {
      expect(params.translateParams?.['count']).toBe(2);
    }
  });

  it('imports only the projects selected in the review dialog', async () => {
    const provider = makeProvider();
    const project = { id: 10, fullPath: 'odin/new-project', name: 'new-project' };
    treeImport.discoverUnmappedProjects.and.resolveTo({ projects: [project] });
    treeImport.importTree.and.resolveTo({
      createdProjects: 1,
      reusedProjects: 0,
      createdFolders: 0,
      reusedFolders: 1,
      skippedArchived: 0,
      reroutedTasks: 0,
      projectMapping: {},
      folderMapping: {},
    });
    store.select.and.returnValue(of(provider));
    dialog.open.and.returnValue({
      afterClosed: () =>
        of({ action: 'import' as const, projectPaths: ['odin/new-project'] }),
    } as ReturnType<MatDialog['open']>);

    await service.checkProviders([provider]);
    const params = snack.open.calls.mostRecent().args[0];
    expect(typeof params).not.toBe('string');
    if (typeof params === 'string' || !params.actionFn) {
      fail('Expected a review action');
      return;
    }
    await params.actionFn();

    expect(treeImport.importTree).toHaveBeenCalledWith(
      provider,
      provider.id,
      new Set(['odin/new-project']),
      {},
    );
  });

  it('links a unique same-name local project instead of creating a duplicate', async () => {
    const provider = makeProvider();
    const project = { id: 10, fullPath: 'odin/odin-auth', name: 'odin-auth' };
    projectService.list$ = of([makeProject('existing-auth', 'ODIN Auth')]);
    treeImport.discoverUnmappedProjects.and.resolveTo({ projects: [project] });
    treeImport.importTree.and.resolveTo({
      createdProjects: 0,
      reusedProjects: 1,
      createdFolders: 0,
      reusedFolders: 1,
      skippedArchived: 0,
      reroutedTasks: 0,
      projectMapping: {},
      folderMapping: {},
    });
    store.select.and.returnValue(of(provider));
    dialog.open.and.returnValue({
      afterClosed: () =>
        of({ action: 'import' as const, projectPaths: ['odin/odin-auth'] }),
    } as ReturnType<MatDialog['open']>);

    await service.checkProviders([provider]);
    const params = snack.open.calls.mostRecent().args[0];
    if (typeof params === 'string' || !params.actionFn) {
      fail('Expected a review action');
      return;
    }
    await params.actionFn();

    expect(treeImport.importTree).toHaveBeenCalledWith(provider, provider.id, new Set(), {
      ['odin/odin-auth']: 'existing-auth',
    });
  });

  it('persists ignored project paths on the provider', async () => {
    const provider = makeProvider({
      treeImportIgnoredProjectPaths: ['odin/already-ignored'],
    });
    treeImport.discoverUnmappedProjects.and.resolveTo({
      projects: [{ id: 10, fullPath: 'odin/new-project', name: 'new-project' }],
    });
    store.select.and.returnValue(of(provider));
    dialog.open.and.returnValue({
      afterClosed: () =>
        of({ action: 'ignore' as const, projectPaths: ['odin/new-project'] }),
    } as ReturnType<MatDialog['open']>);

    await service.checkProviders([provider]);
    const params = snack.open.calls.mostRecent().args[0];
    if (typeof params === 'string' || !params.actionFn) {
      fail('Expected a review action');
      return;
    }
    await params.actionFn();

    expect(store.dispatch).toHaveBeenCalledWith(
      IssueProviderActions.updateIssueProvider({
        issueProvider: {
          id: provider.id,
          changes: {
            treeImportIgnoredProjectPaths: ['odin/already-ignored', 'odin/new-project'],
          },
        },
      }),
    );
  });
});

describe('classifyGitlabProjectDiscoveryCandidates', () => {
  const relay = { id: 55, fullPath: 'odin/relay', name: 'odin-relay' };

  it('omits a project connected through a standalone GitLab provider', () => {
    const provider = makeProvider({
      id: 'relay-provider',
      sourceMode: 'project',
      group: null,
      project: 'odin%2Frelay',
      defaultProjectId: 'relay-sp',
      treeImportFolderMapping: undefined,
    });

    expect(
      classifyGitlabProjectDiscoveryCandidates(
        [relay],
        [provider],
        [makeProject('relay-sp', 'ODIN Relay')],
      ),
    ).toEqual([]);
  });

  it('offers to link a unique normalized same-name project', () => {
    expect(
      classifyGitlabProjectDiscoveryCandidates(
        [relay],
        [],
        [makeProject('relay-sp', 'ODIN Relay')],
      ),
    ).toEqual([
      {
        project: relay,
        existingProject: { id: 'relay-sp', title: 'ODIN Relay' },
      },
    ]);
  });

  it('does not guess when multiple local projects have the same normalized name', () => {
    expect(
      classifyGitlabProjectDiscoveryCandidates(
        [relay],
        [],
        [makeProject('relay-one', 'ODIN Relay'), makeProject('relay-two', 'odin-relay')],
      ),
    ).toEqual([{ project: relay, existingProject: null }]);
  });
});
