import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { first } from 'rxjs/operators';
import { nanoid } from 'nanoid';

import { GitlabApiService } from './gitlab-api/gitlab-api.service';
import { GitlabCfg, GitlabTreeImportEntry } from './gitlab.model';
import {
  GitlabDiscoveredGroup,
  GitlabDiscoveredProject,
  GitlabProjectDiscoveryResult,
  GitlabTreeImportResult,
} from './gitlab-group-tree.model';
import { ProjectService } from '../../../project/project.service';
import { MenuTreeService } from '../../../menu-tree/menu-tree.service';
import {
  MenuTreeFolderNode,
  MenuTreeKind,
  MenuTreeProjectNode,
  MenuTreeTreeNode,
} from '../../../menu-tree/store/menu-tree.model';
import { IssueProviderActions } from '../../store/issue-provider.actions';
import { IssueProviderGitlab } from '../../issue.model';
import { TaskService } from '../../../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../../../tasks/task-archive-orchestrator.service';
import { GITLAB_TYPE } from '../../issue.const';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { Task } from '../../../tasks/task.model';
import { Update } from '@ngrx/entity';

/**
 * One-shot importer that mirrors a GitLab group's subgroup/project structure
 * into SP as a folder tree with one SP project per GitLab project. Idempotent
 * on re-run via mappings on the parent group provider's config
 * (`treeImportMapping`, `treeImportFolderMapping`).
 *
 * Deliberately does NOT create a per-project GitLab provider — the parent
 * group provider stays the single source of polling + credentials, and each
 * imported issue is routed to the mapped SP project at add-task time via
 * `GitlabCommonInterfacesService.getAddTaskDataForCfg`. One token to rotate,
 * one polling loop, N SP projects. See issue #10 discussion.
 *
 * Non-goals (v1, see issue #10): rename/move detection, deletion propagation,
 * two-way tree sync. If a GitLab path changes, a re-run leaves the old SP
 * project orphaned and creates a new one at the new path.
 */
@Injectable({ providedIn: 'root' })
export class GitlabTreeImportService {
  private readonly _gitlabApi = inject(GitlabApiService);
  private readonly _projectService = inject(ProjectService);
  private readonly _menuTree = inject(MenuTreeService);
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);

  async importTree(
    cfg: GitlabCfg,
    parentProviderId: string,
    projectPaths?: ReadonlySet<string>,
    existingProjectIds: Readonly<Record<string, string>> = {},
  ): Promise<GitlabTreeImportResult> {
    if (cfg.sourceMode !== 'group' || !cfg.group) {
      throw new Error('GitLab tree import requires sourceMode=group and a group path.');
    }

    const tree = await this._discoverTree(cfg.group, cfg);

    const projectMapping: Record<string, GitlabTreeImportEntry> = {
      ...cfg.treeImportMapping,
    };
    const folderMapping: Record<string, string> = {
      ...cfg.treeImportFolderMapping,
    };
    const discoveredProjects = new Map<string, GitlabDiscoveredProject>();
    collectProjects(tree, discoveredProjects);
    for (const [projectPath, spProjectId] of Object.entries(existingProjectIds)) {
      const project = discoveredProjects.get(projectPath);
      if (!project || projectMapping[projectPath]) {
        continue;
      }
      projectMapping[projectPath] = {
        spProjectId,
        gitlabProjectId: project.id,
      };
    }
    const result: GitlabTreeImportResult = {
      createdProjects: 0,
      reusedProjects: 0,
      createdFolders: 0,
      reusedFolders: 0,
      skippedArchived: 0,
      reroutedTasks: 0,
      projectMapping,
      folderMapping,
    };

    // Linking an existing SP project is also a provider-ownership migration.
    // Without this step, tasks imported through an older standalone provider
    // retain that provider id. The group provider's next backlog poll then sees
    // the same `<project-path>#<iid>` values as new and imports a second copy.
    // Restrict adoption to the explicitly-linked SP project and exact GitLab
    // path so unrelated issue tasks in that project remain untouched.
    await this.adoptMappedProjectTasks(
      parentProviderId,
      Object.fromEntries(
        Object.entries(projectMapping).map(([projectPath, entry]) => [
          projectPath,
          entry.spProjectId,
        ]),
      ),
    );

    // Pass 1: create SP projects for any discovered GitLab project not already
    // in the mapping. No new GitLab providers — the parent group provider
    // remains the single polling source; routing happens per-issue via
    // getAddTaskDataForCfg. Bulk-dispatch shape from AGENTS.md rule #6: many
    // rapid `addProject` dispatches are followed by `setTimeout(0)` before the
    // menu-tree write reads the settled store.
    const walkProjects = (node: GitlabDiscoveredGroup): void => {
      for (const project of node.projects) {
        if (projectMapping[project.fullPath]) {
          result.reusedProjects++;
          continue;
        }
        if (projectPaths && !projectPaths.has(project.fullPath)) {
          continue;
        }
        const entry = this._createProject(project);
        projectMapping[project.fullPath] = entry;
        result.createdProjects++;
      }
      node.subgroups.forEach(walkProjects);
    };
    walkProjects(tree);

    // Settle the reducer before we compute the new menu-tree — the tree build
    // below only reads what's already been dispatched, but we still want the
    // op-log to record adds in this order to avoid a later-op reading a project
    // that hadn't been persisted yet.
    await new Promise((r) => setTimeout(r, 0));

    // Pass 2: build the fresh nested folder subtree from discovery. Folder ids
    // are stable across runs via folderMapping so users' manual expansion/
    // collapse and drag ordering on OUR folders survive.
    const treeToBuild = projectPaths
      ? filterTreeToMappedProjects(tree, projectMapping)
      : tree;
    const gitlabSubtree = this._buildGitlabSubtree(
      treeToBuild,
      projectMapping,
      folderMapping,
      result,
    );

    // Merge into the existing project tree: strip previous placements of any
    // project we own (so we don't leave duplicates) and any folder we own that
    // no longer appears in the discovery (so pruning eventually works even if
    // rename detection doesn't). Root-append our subtree if we don't already
    // have a root folder for this group.
    const currentTree = this._menuTree.projectTree();
    const ownedProjectIds = new Set(
      Object.values(projectMapping).map((e) => e.spProjectId),
    );
    const activeFolderIds = new Set<string>();
    collectFolderIds(gitlabSubtree, activeFolderIds);
    const previouslyOwnedFolderIds = new Set(Object.values(folderMapping));
    const stalePreviouslyOwnedFolderIds = new Set<string>();
    previouslyOwnedFolderIds.forEach((id) => {
      if (!activeFolderIds.has(id)) {
        stalePreviouslyOwnedFolderIds.add(id);
      }
    });

    const strippedTree = stripOwnedItems(
      currentTree,
      ownedProjectIds,
      activeFolderIds,
      stalePreviouslyOwnedFolderIds,
    );
    const nextTree: MenuTreeTreeNode[] = [gitlabSubtree, ...strippedTree];
    this._menuTree.setProjectTree(nextTree);

    // Persist mappings back onto the parent provider config so future runs can
    // dedup + reuse folder ids.
    this._store.dispatch(
      IssueProviderActions.updateIssueProvider({
        issueProvider: {
          id: parentProviderId,
          changes: {
            treeImportMapping: projectMapping,
            treeImportFolderMapping: folderMapping,
          } as Partial<IssueProviderGitlab>,
        },
      }),
    );

    // Sweep for orphaned tasks whose issueId points at one of the mapped
    // GitLab projects but whose SP projectId doesn't match. This heals the
    // race where a poll imported issues BEFORE the tree-import added the
    // corresponding entry (see issue #24) — those tasks land in the user's
    // fallback project (usually Inbox) and never migrate on their own.
    // Idempotent: a task already in the right SP project is skipped.
    result.reroutedTasks = await this._rerouteOrphanTasks(
      parentProviderId,
      projectMapping,
    );

    return result;
  }

  async discoverUnmappedProjects(cfg: GitlabCfg): Promise<GitlabProjectDiscoveryResult> {
    if (cfg.sourceMode !== 'group' || !cfg.group) {
      return { projects: [] };
    }

    const tree = await this._discoverTree(cfg.group, cfg);
    const mappedPaths = new Set(Object.keys(cfg.treeImportMapping ?? {}));
    const ignoredPaths = new Set(cfg.treeImportIgnoredProjectPaths ?? []);
    const projects: GitlabDiscoveredProject[] = [];
    collectUnmappedProjects(tree, mappedPaths, ignoredPaths, projects);
    projects.sort((a, b) => a.fullPath.localeCompare(b.fullPath));
    return { projects };
  }

  /**
   * Move any task linked to a GitLab issue whose project path is in the
   * mapping BUT whose current SP projectId doesn't match the mapping. Skips
   * sub-tasks (they can't be re-parented independently) and tasks already
   * in the correct project. Runs after the mapping has been dispatched so
   * subsequent polls will route correctly on their own.
   */
  private async _rerouteOrphanTasks(
    parentProviderId: string,
    projectMapping: Record<string, GitlabTreeImportEntry>,
  ): Promise<number> {
    if (Object.keys(projectMapping).length === 0) return 0;
    const allTasks = await firstValueFrom(this._taskService.allTasks$.pipe(first()));
    let moved = 0;
    for (const task of allTasks) {
      if (
        task.issueType !== GITLAB_TYPE ||
        task.issueProviderId !== parentProviderId ||
        !task.issueId ||
        !!task.parentId
      ) {
        continue;
      }
      const projectPath = task.issueId.split('#')[0];
      const entry = projectMapping[projectPath];
      if (!entry) continue;
      if (task.projectId === entry.spProjectId) continue;

      const taskWithSubs = await firstValueFrom(
        this._taskService.getByIdWithSubTaskData$(task.id),
      );
      if (!taskWithSubs) continue;
      this._taskService.moveToProject(taskWithSubs, entry.spProjectId);
      moved++;
    }
    if (moved > 0) {
      // Yield so the meta-reducers observe the move dispatches before the
      // caller's snack reads state (rule #6 bulk-dispatch pattern).
      await new Promise((r) => setTimeout(r, 0));
    }
    return moved;
  }

  async adoptMappedProjectTasks(
    parentProviderId: string,
    existingProjectIds: Readonly<Record<string, string>>,
  ): Promise<void> {
    const linkedProjects = Object.entries(existingProjectIds);
    if (linkedProjects.length === 0) return;

    const archivedTaskIds = new Set(
      (await this._taskArchiveOrchestrator.getArchivedTasks()).map((task) => task.id),
    );
    const activeUpdates: Update<Task>[] = [];
    const archiveUpdates: Update<Task>[] = [];
    const seenTaskIds = new Set<string>();

    for (const [projectPath, spProjectId] of linkedProjects) {
      const projectTasks =
        await this._taskArchiveOrchestrator.getAllTasksForProject(spProjectId);

      for (const task of projectTasks) {
        if (
          seenTaskIds.has(task.id) ||
          task.issueType !== GITLAB_TYPE ||
          !task.issueId ||
          task.issueProviderId === parentProviderId ||
          task.issueId.split('#')[0] !== projectPath
        ) {
          continue;
        }
        seenTaskIds.add(task.id);
        const update: Update<Task> = {
          id: task.id,
          changes: { issueProviderId: parentProviderId },
        };
        if (archivedTaskIds.has(task.id)) {
          archiveUpdates.push(update);
        } else {
          activeUpdates.push(update);
        }
      }
    }

    if (activeUpdates.length > 0) {
      this._store.dispatch(TaskSharedActions.updateTasks({ tasks: activeUpdates }));
    }
    if (archiveUpdates.length > 0) {
      await this._taskArchiveOrchestrator.updateArchiveTasks(archiveUpdates);
    }
    if (activeUpdates.length > 0 || archiveUpdates.length > 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  private async _discoverTree(
    groupPath: string,
    cfg: GitlabCfg,
  ): Promise<GitlabDiscoveredGroup> {
    const [subgroups, projects] = await Promise.all([
      firstValueFrom(this._gitlabApi.getGroupSubgroups$(groupPath, cfg)),
      firstValueFrom(this._gitlabApi.getGroupProjects$(groupPath, cfg)),
    ]);

    const childGroups = await Promise.all(
      subgroups.map(async (sg) => {
        const child = await this._discoverTree(sg.full_path, cfg);
        return { ...child, name: sg.name };
      }),
    );

    const discoveredProjects: GitlabDiscoveredProject[] = projects
      .filter((p) => !p.archived)
      .map((p) => ({
        id: p.id,
        fullPath: p.path_with_namespace,
        name: p.name,
      }));

    return {
      fullPath: groupPath,
      name: groupPath.split('/').pop() ?? groupPath,
      subgroups: childGroups,
      projects: discoveredProjects,
    };
  }

  private _createProject(project: GitlabDiscoveredProject): GitlabTreeImportEntry {
    const spProjectId = this._projectService.add({ title: project.name });
    return {
      spProjectId,
      gitlabProjectId: project.id,
    };
  }

  private _buildGitlabSubtree(
    node: GitlabDiscoveredGroup,
    projectMapping: Record<string, GitlabTreeImportEntry>,
    folderMapping: Record<string, string>,
    result: GitlabTreeImportResult,
  ): MenuTreeFolderNode {
    const children: MenuTreeTreeNode[] = [];

    for (const subgroup of node.subgroups) {
      children.push(
        this._buildGitlabSubtree(subgroup, projectMapping, folderMapping, result),
      );
    }

    for (const project of node.projects) {
      const entry = projectMapping[project.fullPath];
      if (!entry) {
        // Shouldn't happen (pass 1 populated the mapping), but skip defensively
        // rather than throw — partial trees are more useful than none.
        continue;
      }
      const projectNode: MenuTreeProjectNode = {
        k: MenuTreeKind.PROJECT,
        id: entry.spProjectId,
      };
      children.push(projectNode);
    }

    let folderId = folderMapping[node.fullPath];
    if (folderId) {
      result.reusedFolders++;
    } else {
      folderId = createFolderId();
      folderMapping[node.fullPath] = folderId;
      result.createdFolders++;
    }

    return {
      k: MenuTreeKind.FOLDER,
      id: folderId,
      name: node.name,
      isExpanded: true,
      children,
    };
  }
}

// -- helpers ---------------------------------------------------------------

const collectUnmappedProjects = (
  node: GitlabDiscoveredGroup,
  mappedPaths: ReadonlySet<string>,
  ignoredPaths: ReadonlySet<string>,
  target: GitlabDiscoveredProject[],
): void => {
  for (const project of node.projects) {
    if (!mappedPaths.has(project.fullPath) && !ignoredPaths.has(project.fullPath)) {
      target.push(project);
    }
  }
  node.subgroups.forEach((subgroup) =>
    collectUnmappedProjects(subgroup, mappedPaths, ignoredPaths, target),
  );
};

const collectProjects = (
  node: GitlabDiscoveredGroup,
  target: Map<string, GitlabDiscoveredProject>,
): void => {
  node.projects.forEach((project) => target.set(project.fullPath, project));
  node.subgroups.forEach((subgroup) => collectProjects(subgroup, target));
};

const filterTreeToMappedProjects = (
  node: GitlabDiscoveredGroup,
  projectMapping: Readonly<Record<string, GitlabTreeImportEntry>>,
): GitlabDiscoveredGroup => ({
  ...node,
  projects: node.projects.filter((project) => !!projectMapping[project.fullPath]),
  subgroups: node.subgroups
    .map((subgroup) => filterTreeToMappedProjects(subgroup, projectMapping))
    .filter((subgroup) => subgroup.projects.length > 0 || subgroup.subgroups.length > 0),
});

const createFolderId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `folder-${nanoid()}`;
};

const collectFolderIds = (node: MenuTreeTreeNode, acc: Set<string>): void => {
  if (node.k === MenuTreeKind.FOLDER) {
    acc.add(node.id);
    node.children.forEach((c) => collectFolderIds(c, acc));
  }
};

/**
 * Removes every project node whose id is in `ownedProjectIds` and every folder
 * whose id is in `stalePreviouslyOwnedFolderIds`. Folders in `activeFolderIds`
 * are also stripped (they will be re-added by the fresh subtree) so the tree
 * never contains a folder id in two places. Empty folders left behind by
 * pruning are preserved — they may be user-created ones that happened to hold
 * only our projects.
 */
const stripOwnedItems = (
  tree: MenuTreeTreeNode[],
  ownedProjectIds: Set<string>,
  activeFolderIds: Set<string>,
  stalePreviouslyOwnedFolderIds: Set<string>,
): MenuTreeTreeNode[] => {
  const walk = (nodes: MenuTreeTreeNode[]): MenuTreeTreeNode[] => {
    const out: MenuTreeTreeNode[] = [];
    for (const node of nodes) {
      if (node.k === MenuTreeKind.PROJECT) {
        if (ownedProjectIds.has(node.id)) {
          continue;
        }
        out.push(node);
        continue;
      }
      if (node.k === MenuTreeKind.FOLDER) {
        if (activeFolderIds.has(node.id) || stalePreviouslyOwnedFolderIds.has(node.id)) {
          continue;
        }
        out.push({ ...node, children: walk(node.children) });
        continue;
      }
      out.push(node);
    }
    return out;
  };
  return walk(tree);
};
