import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  CodexPlanningGitlabEpicSnapshot,
  CodexPlanningGitlabMilestoneSnapshot,
  CodexPlanningGitlabPortfolioSnapshot,
  CodexPlanningGitlabRelationshipSnapshot,
  CodexPlanningGitlabWorkItemSnapshot,
  CodexPlanningTaskOwnership,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { IssueProviderGitlab } from '../../issue/issue.model';
import { GitlabApiService } from '../../issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { GitlabGraphqlApiService } from '../../issue/providers/gitlab/gitlab-api/gitlab-graphql-api.service';
import {
  GitlabIssueLink,
  GitlabOriginalEpic,
} from '../../issue/providers/gitlab/gitlab-api/gitlab-api-responses';
import { GitlabIssue } from '../../issue/providers/gitlab/gitlab-issue.model';
import { GitlabGqlEpicWorkItem } from '../../issue/providers/gitlab/gitlab-api/gitlab-graphql-responses';
import { Task } from '../../tasks/task.model';

const MAX_WORK_ITEMS = 500;
const MAX_EPICS = 100;
const MAX_DESCRIPTION_LENGTH = 2_000;
const MAX_RELATIONSHIP_LOOKUPS = 40;
const RELATIONSHIP_CONCURRENCY = 8;
const PROVIDER_CACHE_MS = 5 * 60_000;
const RELATIONSHIP_CACHE_MS = 15 * 60_000;

interface ProviderPortfolioResult {
  provider: IssueProviderGitlab;
  issues: GitlabIssue[];
  epics: GitlabOriginalEpic[];
  warnings: string[];
}

const providerLabel = (provider: IssueProviderGitlab): string =>
  provider.group || provider.project || provider.id;

const classifyOwnership = (
  assigneeUsernames: string[],
  currentUsername: string | null | undefined,
): CodexPlanningTaskOwnership => {
  if (assigneeUsernames.length === 0) {
    return 'unassigned';
  }
  if (!currentUsername) {
    return 'unknown';
  }
  const normalizedCurrentUsername = currentUsername.toLocaleLowerCase();
  return assigneeUsernames.some(
    (username) => username.toLocaleLowerCase() === normalizedCurrentUsername,
  )
    ? 'mine'
    : 'other';
};

const milestoneSnapshot = (
  milestone: GitlabIssue['milestone'] | null | undefined,
): CodexPlanningGitlabMilestoneSnapshot | null => {
  if (!milestone || typeof milestone !== 'object') {
    return null;
  }
  return {
    title: milestone.title ?? '',
    description: milestone.description ?? '',
    startDay: milestone.start_date || null,
    dueDay: milestone.due_date || null,
    state: milestone.state ?? '',
  };
};

const projectPathFromRef = (ref: string): string => ref.split('#')[0] ?? '';

const refFromIssueUrl = (url: string, iid: number): string => {
  try {
    const marker = '/-/issues/';
    const path = new URL(url).pathname;
    const markerIndex = path.indexOf(marker);
    const projectPath = markerIndex >= 0 ? path.slice(0, markerIndex) : '';
    return projectPath ? `${projectPath.replace(/^\//, '')}#${iid}` : `#${iid}`;
  } catch {
    return `#${iid}`;
  }
};

const relationshipSnapshot = (
  link: GitlabIssueLink,
): CodexPlanningGitlabRelationshipSnapshot => ({
  targetRef: refFromIssueUrl(link.web_url, link.iid),
  targetTitle: link.title,
  type: link.link_type,
  state: link.state,
});

const priorityScore = (item: CodexPlanningGitlabWorkItemSnapshot): number => {
  const labels = item.labels.map((label) => label.toLocaleLowerCase());
  let score = item.ownership === 'mine' ? 100 : item.ownership === 'unassigned' ? 50 : 0;
  if (labels.some((label) => label.includes('security'))) score += 40;
  if (labels.some((label) => /priority::(critical|highest|1)/.test(label))) score += 30;
  if (item.milestone?.dueDay) score += 20;
  if (item.dueDay) score += 10;
  return score;
};

@Injectable({ providedIn: 'root' })
export class CodexPlanningPortfolioService {
  private readonly _gitlabApi = inject(GitlabApiService);
  private readonly _gitlabGraphqlApi = inject(GitlabGraphqlApiService);
  private readonly _providerCache = new Map<
    string,
    { expiresAt: number; result: ProviderPortfolioResult }
  >();
  private readonly _relationshipCache = new Map<
    string,
    {
      expiresAt: number;
      issueUpdatedAt: string;
      relationships: CodexPlanningGitlabRelationshipSnapshot[];
    }
  >();

  async buildPortfolio(
    providers: ReadonlyArray<IssueProviderGitlab>,
    tasks: ReadonlyArray<Task>,
    currentUsernames: ReadonlyMap<string, string | null>,
  ): Promise<CodexPlanningGitlabPortfolioSnapshot> {
    const enabledProviders = providers.filter(
      (provider) => provider.isEnabled && !!provider.token,
    );
    const providerResults = await Promise.all(
      enabledProviders.map((provider) => this._loadProviderCached(provider)),
    );
    const tasksByIssue = new Map(
      tasks
        .filter(
          (task) =>
            task.issueType === 'GITLAB' && !!task.issueProviderId && !!task.issueId,
        )
        .map((task) => [`${task.issueProviderId}\u0000${task.issueId}`, task]),
    );
    const workItemsByUrl = new Map<
      string,
      { item: CodexPlanningGitlabWorkItemSnapshot; provider: IssueProviderGitlab }
    >();

    for (const result of providerResults) {
      for (const issue of result.issues) {
        const task = tasksByIssue.get(`${result.provider.id}\u0000${issue.id}`);
        const assigneeUsernames = [
          ...new Set(
            (issue.assignees ?? (issue.assignee ? [issue.assignee] : []))
              .map((assignee) => assignee.username)
              .filter(Boolean),
          ),
        ].sort((a, b) => a.localeCompare(b));
        const lastActivityMs =
          task?.lastUserNoteAt ?? task?.issueLastUpdated ?? Date.parse(issue.updated_at);
        const item: CodexPlanningGitlabWorkItemSnapshot = {
          ref: issue.id,
          title: issue.title,
          description: (issue.body ?? '').slice(0, MAX_DESCRIPTION_LENGTH),
          projectPath: projectPathFromRef(issue.id),
          url: issue.url,
          workItemType: issue.workItemType ?? 'Issue',
          state: issue.state,
          status: issue.status?.name ?? null,
          labels: issue.labels ?? [],
          milestone: milestoneSnapshot(issue.milestone),
          createdAt: issue.created_at,
          updatedAt: issue.updated_at,
          lastActivityAt: Number.isFinite(lastActivityMs)
            ? new Date(lastActivityMs).toISOString()
            : issue.updated_at,
          dueDay: issue.due_date ?? null,
          weight: Number.isFinite(issue.weight) ? (issue.weight ?? null) : null,
          timeEstimateMinutes: Math.round((issue.timeEstimateSeconds ?? 0) / 60),
          timeSpentMinutes: Math.round((issue.timeSpentSeconds ?? 0) / 60),
          assigneeUsernames,
          ownership: classifyOwnership(
            assigneeUsernames,
            currentUsernames.get(result.provider.id),
          ),
          importedTaskId: task?.id ?? null,
          relationships: [],
        };
        const existing = workItemsByUrl.get(issue.url);
        if (!existing || (task && !existing.item.importedTaskId)) {
          workItemsByUrl.set(issue.url, { item, provider: result.provider });
        }
      }
    }

    const workItemEntries = [...workItemsByUrl.values()]
      .sort((a, b) => priorityScore(b.item) - priorityScore(a.item))
      .slice(0, MAX_WORK_ITEMS);
    await this._loadRelationships(workItemEntries);

    const epicsByUrl = new Map<string, CodexPlanningGitlabEpicSnapshot>();
    for (const epic of providerResults.flatMap((result) => result.epics)) {
      if (epicsByUrl.size >= MAX_EPICS) break;
      epicsByUrl.set(epic.web_url, {
        ref: epic.references?.full || epic.references?.relative || `&${epic.iid}`,
        title: epic.title,
        description: (epic.description ?? '').slice(0, MAX_DESCRIPTION_LENGTH),
        url: epic.web_url,
        state: epic.state,
        labels: epic.labels ?? [],
        startDay: epic.start_date ?? null,
        dueDay: epic.due_date ?? null,
        createdAt: epic.created_at,
        updatedAt: epic.updated_at,
      });
    }

    return {
      refreshedAt: new Date().toISOString(),
      workItems: workItemEntries.map(({ item }) => item),
      epics: [...epicsByUrl.values()],
      warnings: providerResults.flatMap((result) => result.warnings),
    };
  }

  private async _loadProvider(
    provider: IssueProviderGitlab,
  ): Promise<ProviderPortfolioResult> {
    const warnings: string[] = [];
    const [issues, epics] = await Promise.all([
      firstValueFrom(this._gitlabApi.getPlanningIssues$(provider)).catch(() => {
        warnings.push(`Could not load open work items from ${providerLabel(provider)}.`);
        return [];
      }),
      this._loadEpics(provider, warnings),
    ]);
    return { provider, issues, epics, warnings };
  }

  private async _loadProviderCached(
    provider: IssueProviderGitlab,
  ): Promise<ProviderPortfolioResult> {
    const cacheKey = JSON.stringify([
      provider.id,
      provider.sourceMode,
      provider.group,
      provider.project,
    ]);
    const cached = this._providerCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.result, provider };
    }
    const result = await this._loadProvider(provider);
    this._providerCache.set(cacheKey, {
      expiresAt: Date.now() + PROVIDER_CACHE_MS,
      result,
    });
    return result;
  }

  private async _loadEpics(
    provider: IssueProviderGitlab,
    warnings: string[],
  ): Promise<GitlabOriginalEpic[]> {
    if (provider.sourceMode !== 'group' || !provider.group) return [];
    const workItemEpics = await firstValueFrom(
      this._gitlabGraphqlApi.getGroupEpicWorkItems$(provider.group, provider),
    ).catch(() => null);
    if (workItemEpics) {
      return workItemEpics.map((epic) => this._mapEpicWorkItem(epic));
    }
    return firstValueFrom(this._gitlabApi.getGroupEpics$(provider.group, provider)).catch(
      () => {
        warnings.push(
          `Epics are unavailable for ${providerLabel(provider)}; planning continued without them.`,
        );
        return [];
      },
    );
  }

  private _mapEpicWorkItem(epic: GitlabGqlEpicWorkItem): GitlabOriginalEpic {
    const dates = epic.widgets.find(
      (widget) => widget.__typename === 'WorkItemWidgetStartAndDueDate',
    );
    const startDate = dates && 'startDate' in dates ? dates.startDate : null;
    const dueDate = dates && 'dueDate' in dates ? dates.dueDate : null;
    return {
      id: Number(epic.id.split('/').pop()) || 0,
      iid: Number(epic.iid),
      group_id: 0,
      title: epic.title,
      description: epic.description,
      state: epic.state === 'OPEN' ? 'opened' : 'closed',
      labels: epic.labels.nodes.map((label) => label.title),
      start_date: startDate,
      due_date: dueDate,
      created_at: epic.createdAt,
      updated_at: epic.updatedAt,
      web_url: epic.webUrl,
      references: {
        short: `&${epic.iid}`,
        relative: `&${epic.iid}`,
        full: epic.reference,
      },
    };
  }

  private async _loadRelationships(
    entries: Array<{
      item: CodexPlanningGitlabWorkItemSnapshot;
      provider: IssueProviderGitlab;
    }>,
  ): Promise<void> {
    const candidates = entries.slice(0, MAX_RELATIONSHIP_LOOKUPS);
    const now = Date.now();
    const uncached = candidates.filter(({ item }) => {
      const cached = this._relationshipCache.get(item.url);
      if (cached && cached.expiresAt > now && cached.issueUpdatedAt === item.updatedAt) {
        item.relationships = cached.relationships;
        return false;
      }
      return true;
    });
    for (let index = 0; index < uncached.length; index += RELATIONSHIP_CONCURRENCY) {
      const batch = uncached.slice(index, index + RELATIONSHIP_CONCURRENCY);
      await Promise.all(
        batch.map(async ({ item, provider }) => {
          const links = await firstValueFrom(
            this._gitlabApi.getIssueLinks$(item.ref, provider),
          ).catch(() => []);
          item.relationships = links.map(relationshipSnapshot);
          this._relationshipCache.set(item.url, {
            expiresAt: Date.now() + RELATIONSHIP_CACHE_MS,
            issueUpdatedAt: item.updatedAt,
            relationships: item.relationships,
          });
        }),
      );
    }
  }
}
