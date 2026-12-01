import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { GITLAB_TYPE, ICAL_TYPE } from './issue.const';
import { IssueDataReduced, IssueProvider, IssueProviderKey } from './issue.model';
import { getCalendarEventIdCandidates } from '../calendar-integration/get-calendar-event-id-candidates';
import { ICalIssueReduced } from './providers/calendar/calendar.model';
import { GitlabCfg } from './providers/gitlab/gitlab.model';
import { findMovedGitlabIssueIdCandidates } from './providers/gitlab/generate-gitlab-task-id';

export const getIssueIdCandidates = async (
  taskArchive: TaskArchiveOrchestratorService,
  issueProviderKey: IssueProviderKey,
  issueProviderId: string,
  issueDataReduced: IssueDataReduced,
  providerCfg: unknown,
): Promise<string[] | undefined> => {
  if (issueProviderKey === ICAL_TYPE) {
    return getCalendarEventIdCandidates(issueDataReduced as ICalIssueReduced);
  }

  if (issueProviderKey === GITLAB_TYPE) {
    const cfg = providerCfg as Partial<GitlabCfg>;
    if ((cfg.sourceMode ?? 'project') === 'project' && cfg.project) {
      const existingIds =
        await taskArchive.getAllIssueIdsForProviderEverywhere(issueProviderId);
      return findMovedGitlabIssueIdCandidates(
        String(issueDataReduced.id),
        cfg.project,
        existingIds.map(String),
      );
    }
  }

  return undefined;
};

export const adoptMappedGitlabTasksFromLegacyProvider = async (
  taskArchive: TaskArchiveOrchestratorService,
  issueProviderKey: IssueProviderKey,
  issueProviderId: string,
  issueId: string,
  issueIdCandidates: string[] | undefined,
  providerCfg: IssueProvider,
): Promise<boolean> => {
  if (issueProviderKey !== GITLAB_TYPE) return false;
  const cfg = providerCfg as Partial<GitlabCfg>;
  if ((cfg.sourceMode ?? 'project') !== 'group') return false;

  const separatorIndex = issueId.lastIndexOf('#');
  if (separatorIndex <= 0) return false;
  const projectPath = issueId.slice(0, separatorIndex);
  const mappedProjectId = cfg.treeImportMapping?.[projectPath]?.spProjectId;
  if (!mappedProjectId) return false;

  const candidateIds = new Set([issueId, ...(issueIdCandidates ?? [])]);
  const matchingTasks = (await taskArchive.getAllTasksEverywhere()).filter(
    (task) =>
      task.issueType === GITLAB_TYPE &&
      task.projectId === mappedProjectId &&
      !!task.issueId &&
      candidateIds.has(String(task.issueId)),
  );

  let didUpdate = false;
  for (const task of matchingTasks) {
    if (task.issueProviderId !== issueProviderId || task.issueId !== issueId) {
      await taskArchive.updateEverywhere(task.id, { issueProviderId, issueId });
      didUpdate = true;
    }
  }
  if (didUpdate) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return matchingTasks.length > 0;
};
