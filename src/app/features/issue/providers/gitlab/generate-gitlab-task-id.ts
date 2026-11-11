/**
 * Generates a stable local task ID for a GitLab issue import.
 *
 * Project-scoped providers use their configured current project path plus iid so
 * old and new paths converge while a project rename is being reconciled.
 */
export const generateGitlabTaskId = (
  issueProviderId: string,
  issueId: string,
  configuredProject?: string,
): string => {
  const separatorIndex = issueId.lastIndexOf('#');
  const stableIssueId =
    configuredProject && separatorIndex >= 0
      ? `${configuredProject}${issueId.slice(separatorIndex)}`
      : issueId;
  return `gitlab_${issueProviderId}_${stableIssueId}`;
};

export const generateGitlabTaskIdForConfig = (
  issueProviderId: string,
  issueId: string,
  config: { sourceMode?: string | null; project?: string | null },
): string =>
  generateGitlabTaskId(
    issueProviderId,
    issueId,
    (config.sourceMode ?? 'project') === 'project'
      ? (config.project ?? undefined)
      : undefined,
  );

export const findMovedGitlabIssueIdCandidates = (
  issueId: string,
  configuredProject: string,
  existingIds: ReadonlyArray<string>,
): string[] => {
  const separatorIndex = issueId.lastIndexOf('#');
  if (separatorIndex <= 0) return [];
  const projectSlug = configuredProject.split('/').at(-1)?.toLocaleLowerCase();
  const iidSuffix = issueId.slice(separatorIndex);
  return existingIds.filter((existingId) => {
    const existingSeparatorIndex = existingId.lastIndexOf('#');
    return (
      existingSeparatorIndex > 0 &&
      existingId.endsWith(iidSuffix) &&
      existingId
        .slice(0, existingSeparatorIndex)
        .split('/')
        .at(-1)
        ?.toLocaleLowerCase() === projectSlug
    );
  });
};
