import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { IssueLog } from '../../../../core/log';
import { SnackService } from '../../../../core/snack/snack.service';
import { T } from '../../../../t.const';
import { IssueProvider, IssueProviderGitlab } from '../../issue.model';
import { IssueProviderActions } from '../../store/issue-provider.actions';
import { selectIssueProviderById } from '../../store/issue-provider.selectors';
import { Project } from '../../../project/project.model';
import { ProjectService } from '../../../project/project.service';
import {
  DialogGitlabProjectDiscoveryComponent,
  GitlabProjectDiscoveryDialogResult,
} from './dialog-gitlab-project-discovery/dialog-gitlab-project-discovery.component';
import {
  GitlabDiscoveredProject,
  GitlabProjectDiscoveryCandidate,
} from './gitlab-group-tree.model';
import { GitlabTreeImportService } from './gitlab-tree-import.service';

const hasTreeImport = (provider: IssueProviderGitlab): boolean =>
  Object.keys(provider.treeImportMapping ?? {}).length > 0 ||
  Object.keys(provider.treeImportFolderMapping ?? {}).length > 0;

export const isGitlabTreeDiscoveryProvider = (
  provider: IssueProvider,
): provider is IssueProviderGitlab =>
  provider.issueProviderKey === 'GITLAB' &&
  provider.isEnabled &&
  provider.sourceMode === 'group' &&
  !!provider.group &&
  !!provider.token &&
  hasTreeImport(provider);

const normalizeProjectIdentity = (value: string): string =>
  value
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

const normalizeGitlabProjectRef = (value: string): string => {
  try {
    return decodeURIComponent(value)
      .replace(/^\/+|\/+$/g, '')
      .toLocaleLowerCase();
  } catch {
    return value.replace(/^\/+|\/+$/g, '').toLocaleLowerCase();
  }
};

const getConnectedProjectId = (
  project: GitlabDiscoveredProject,
  providers: ReadonlyArray<IssueProvider>,
): string | null => {
  for (const candidate of providers) {
    if (candidate.issueProviderKey !== 'GITLAB') {
      continue;
    }

    const mappedProjectId = candidate.treeImportMapping?.[project.fullPath]?.spProjectId;
    if (mappedProjectId) {
      return mappedProjectId;
    }

    const sourceMode = candidate.sourceMode ?? 'project';
    const configuredProject = candidate.project?.toString();
    if (
      sourceMode === 'project' &&
      configuredProject &&
      typeof candidate.defaultProjectId === 'string' &&
      (configuredProject === String(project.id) ||
        normalizeGitlabProjectRef(configuredProject) ===
          normalizeGitlabProjectRef(project.fullPath))
    ) {
      return candidate.defaultProjectId;
    }
  }
  return null;
};

export const classifyGitlabProjectDiscoveryCandidates = (
  projects: ReadonlyArray<GitlabDiscoveredProject>,
  providers: ReadonlyArray<IssueProvider>,
  localProjects: ReadonlyArray<Project>,
): GitlabProjectDiscoveryCandidate[] => {
  const localProjectsById = new Map(
    localProjects.map((project) => [project.id, project]),
  );
  return projects.flatMap((project) => {
    const connectedProjectId = getConnectedProjectId(project, providers);
    if (connectedProjectId && localProjectsById.has(connectedProjectId)) {
      return [];
    }

    const normalizedName = normalizeProjectIdentity(project.name);
    const matchingProjects = localProjects.filter(
      (localProject) => normalizeProjectIdentity(localProject.title) === normalizedName,
    );
    const existingProject =
      matchingProjects.length === 1
        ? { id: matchingProjects[0].id, title: matchingProjects[0].title }
        : null;
    return [{ project, existingProject }];
  });
};

@Injectable({ providedIn: 'root' })
export class GitlabProjectDiscoveryService {
  private readonly _treeImport = inject(GitlabTreeImportService);
  private readonly _dialog = inject(MatDialog);
  private readonly _snack = inject(SnackService);
  private readonly _store = inject(Store);
  private readonly _projectService = inject(ProjectService);

  async checkProviders(providers: ReadonlyArray<IssueProvider>): Promise<void> {
    for (const provider of providers) {
      if (!isGitlabTreeDiscoveryProvider(provider)) {
        continue;
      }

      try {
        const mappedProjectIds = Object.fromEntries(
          Object.entries(provider.treeImportMapping ?? {}).map(([projectPath, entry]) => [
            projectPath,
            entry.spProjectId,
          ]),
        );
        await this._treeImport.adoptMappedProjectTasks(provider.id, mappedProjectIds);
        const result = await this._treeImport.discoverUnmappedProjects(provider);
        const localProjects = await firstValueFrom(this._projectService.list$);
        const candidates = classifyGitlabProjectDiscoveryCandidates(
          result.projects,
          providers,
          localProjects,
        );
        if (candidates.length === 0) {
          continue;
        }

        this._showDiscoverySnack(provider, candidates);
        return;
      } catch (error) {
        IssueLog.err('GitLab project discovery failed', error);
      }
    }
  }

  private _showDiscoverySnack(
    provider: IssueProviderGitlab,
    candidates: ReadonlyArray<GitlabProjectDiscoveryCandidate>,
  ): void {
    this._snack.open({
      type: 'CUSTOM',
      msg: T.F.GITLAB.PROJECT_DISCOVERY.SNACK,
      translateParams: {
        count: candidates.length,
        group: provider.group ?? '',
      },
      actionStr: T.F.GITLAB.PROJECT_DISCOVERY.REVIEW,
      actionFn: () => this._review(provider.id, provider.group ?? '', candidates),
      config: { duration: 30_000 },
    });
  }

  private async _review(
    providerId: string,
    group: string,
    candidates: ReadonlyArray<GitlabProjectDiscoveryCandidate>,
  ): Promise<void> {
    const result = await firstValueFrom(
      this._dialog
        .open<
          DialogGitlabProjectDiscoveryComponent,
          {
            group: string;
            candidates: ReadonlyArray<GitlabProjectDiscoveryCandidate>;
          },
          GitlabProjectDiscoveryDialogResult | undefined
        >(DialogGitlabProjectDiscoveryComponent, {
          data: { group, candidates },
          width: '560px',
          maxWidth: '95vw',
        })
        .afterClosed(),
    );
    if (!result) {
      return;
    }

    let provider: IssueProviderGitlab;
    try {
      provider = await firstValueFrom(
        this._store.select(
          selectIssueProviderById<IssueProviderGitlab>(providerId, 'GITLAB'),
        ),
      );
    } catch {
      return;
    }

    if (result.action === 'ignore') {
      const ignoredPaths = new Set(provider.treeImportIgnoredProjectPaths ?? []);
      result.projectPaths.forEach((path) => ignoredPaths.add(path));
      this._store.dispatch(
        IssueProviderActions.updateIssueProvider({
          issueProvider: {
            id: provider.id,
            changes: {
              treeImportIgnoredProjectPaths: [...ignoredPaths].sort(),
            } as Partial<IssueProviderGitlab>,
          },
        }),
      );
      return;
    }

    try {
      const selectedPaths = new Set(result.projectPaths);
      const existingProjectIds: Record<string, string> = {};
      const projectPaths = new Set<string>();
      for (const candidate of candidates) {
        if (!selectedPaths.has(candidate.project.fullPath)) {
          continue;
        }
        if (candidate.existingProject) {
          existingProjectIds[candidate.project.fullPath] = candidate.existingProject.id;
        } else {
          projectPaths.add(candidate.project.fullPath);
        }
      }
      await this._treeImport.importTree(
        provider,
        provider.id,
        projectPaths,
        existingProjectIds,
      );
      this._snack.open({
        type: 'SUCCESS',
        msg: T.F.GITLAB.PROJECT_DISCOVERY.IMPORT_SUCCESS,
        translateParams: { count: result.projectPaths.length },
      });
    } catch (error) {
      IssueLog.err('GitLab discovered project import failed', error);
      this._snack.open({
        type: 'ERROR',
        msg: T.F.GITLAB.PROJECT_DISCOVERY.IMPORT_ERROR,
      });
    }
  }
}
