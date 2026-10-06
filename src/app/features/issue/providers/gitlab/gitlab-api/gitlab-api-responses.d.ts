export type GitlabOriginalIssueState = 'open' | 'closed' | 'all';
export type GitlabOriginalMilestoneState = 'active' | 'closed';
export type GitlabOriginalUserState = 'active' | 'blocked';

export type GitlabOriginalMilestone = Readonly<{
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  start_date: string;
  due_date: string;
  state: GitlabOriginalMilestoneState;
  created_at: string;
  updated_at: string;
}>;

export type GitlabOriginalUser = Readonly<{
  id: number;
  username: string;
  name: string;
  state: GitlabOriginalUserState;
  avatar_url: string;
  web_url: string;
}>;

export type GitlabOriginalIssue = Readonly<{
  // unique identifier used in GitLab db and is only usable for admins in many cases
  id: number;
  // unique only on a project level
  iid: number;
  project_id: number;
  title: string;
  issue_type?: string;
  description: string;
  state: GitlabOriginalIssueState;
  weight: number;
  created_at: string;
  updated_at: string;
  closed_at: string;
  closed_by: string;
  labels: string[];
  milestone: unknown;
  assignees: GitlabOriginalUser[];
  author: GitlabOriginalUser;
  assignee: GitlabOriginalUser;
  user_notes_count: number;
  merge_requests_count: number;
  upvotes: number;
  downvotes: number;
  due_date: string;
  confidential: boolean;
  discussion_locked: boolean;
  web_url: string;
  time_stats: {
    time_estimate: number;
    total_time_spent: number;
    human_time_estimate: string;
    human_total_time_spent: string;
  };
  task_completion_status: {
    count: number;
    completed_count: number;
  };
  has_tasks: boolean;
  task_status: string;
  _links: {
    self: string;
    notes: string;
    award_emoji: string;
    project: string;
  };
  references: {
    short: string;
    relative: string;
    full: string;
  };
  moved_to_id: number;
}>;

export type GitlabOriginalEpic = Readonly<{
  id: number;
  iid: number;
  group_id: number;
  title: string;
  description: string | null;
  state: 'opened' | 'closed';
  labels: string[];
  start_date: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  web_url: string;
  references: {
    short: string;
    relative: string;
    full: string;
  };
}>;

export type GitlabOriginalComment = Readonly<{
  id: number;
  body: string;
  attachment: string;
  author: GitlabOriginalUser;
  created_at: string;
  updated_at: string;
  system: boolean;
  noteable_id: number;
  noteable_type: string;
  noteable_iid: number;
  resolvable: boolean;
  /** GitLab flags notes visible only to project members with `internal:
   *  true` (formerly `confidential`; both names return in some payloads).
   *  Used by the comments dialog to badge "Internal" notes. */
  internal?: boolean;
  confidential?: boolean;
}>;

export type GitlabDiscussion = Readonly<{
  id: string;
  individual_note: boolean;
  notes: readonly GitlabOriginalComment[];
}>;

export type GitlabAwardEmoji = Readonly<{
  id: number;
  name: string;
  user: GitlabOriginalUser;
  created_at: string;
  updated_at: string;
  awardable_id: number;
  awardable_type: 'Issue' | 'Note' | string;
}>;

export type GitlabIssueLinkType = 'relates_to' | 'blocks' | 'is_blocked_by';

export type GitlabIssueLink = Readonly<{
  id: number;
  iid: number;
  issue_link_id: number;
  project_id: number;
  title: string;
  state: 'opened' | 'closed';
  web_url: string;
  link_type: GitlabIssueLinkType;
  link_created_at: string;
  link_updated_at: string;
}>;

// Subset of GET /groups/:id/subgroups response — only the fields the tree
// importer uses. Full response has ~30 fields; we deliberately narrow to
// keep the plugin-migration seam small (fewer surface bindings to break).
export type GitlabOriginalSubgroup = Readonly<{
  id: number;
  name: string;
  path: string;
  full_path: string;
  parent_id: number | null;
}>;

// Subset of GET /groups/:id/projects response.
export type GitlabOriginalGroupProject = Readonly<{
  id: number;
  name: string;
  path: string;
  path_with_namespace: string;
  archived: boolean;
  namespace: {
    id: number;
    full_path: string;
  };
}>;
