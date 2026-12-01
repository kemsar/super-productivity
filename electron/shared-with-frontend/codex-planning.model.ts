export type CodexPlanningHorizon = 'day' | 'week' | 'month';
export type CodexPlanningMode = 'planner' | 'today';

export type CodexPlanningTaskOwnership =
  | 'local'
  | 'mine'
  | 'unassigned'
  | 'other'
  | 'unknown';

export interface CodexPlanningTaskSnapshot {
  id: string;
  title: string;
  projectTitle: string | null;
  timeEstimateMinutes: number;
  timeSpentMinutes: number;
  dueDay: string | null;
  dueWithTime: number | null;
  deadlineDay: string | null;
  deadlineWithTime: number | null;
  issueType: string | null;
  issueId: string | null;
  issueState: string | null;
  issueStatus: string | null;
  issuePoints: number | null;
  assigneeUsernames: string[];
  ownership: CodexPlanningTaskOwnership;
  notes: string;
  isOnToday: boolean;
  /** 3 = high, 2 = medium, 1 = low; absent on older snapshots. */
  priority?: 1 | 2 | 3 | null;
}

export interface CodexPlanningProjectSnapshot {
  id: string;
  title: string;
  createsGitlabIssue: boolean;
}

export interface CodexPlanningGitlabMilestoneSnapshot {
  title: string;
  description: string;
  startDay: string | null;
  dueDay: string | null;
  state: string;
}

export interface CodexPlanningGitlabRelationshipSnapshot {
  targetRef: string;
  targetTitle: string;
  type: 'relates_to' | 'blocks' | 'is_blocked_by';
  state: string;
}

export interface CodexPlanningGitlabWorkItemSnapshot {
  ref: string;
  title: string;
  description: string;
  projectPath: string;
  url: string;
  workItemType: string;
  state: string;
  status: string | null;
  labels: string[];
  milestone: CodexPlanningGitlabMilestoneSnapshot | null;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  dueDay: string | null;
  weight: number | null;
  timeEstimateMinutes: number;
  timeSpentMinutes: number;
  assigneeUsernames: string[];
  ownership: CodexPlanningTaskOwnership;
  importedTaskId: string | null;
  relationships: CodexPlanningGitlabRelationshipSnapshot[];
}

export interface CodexPlanningGitlabEpicSnapshot {
  ref: string;
  title: string;
  description: string;
  url: string;
  state: string;
  labels: string[];
  startDay: string | null;
  dueDay: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CodexPlanningGitlabPortfolioSnapshot {
  refreshedAt: string;
  workItems: CodexPlanningGitlabWorkItemSnapshot[];
  epics: CodexPlanningGitlabEpicSnapshot[];
  warnings: string[];
}

export interface CodexPlanningScheduledItemSnapshot {
  title: string;
  start: number;
  end: number;
  source: 'task' | 'calendar' | 'repeat';
}

export interface CodexPlanningDaySnapshot {
  date: string;
  availableMinutes: number | null;
  plannedMinutes: number;
  scheduledItems: CodexPlanningScheduledItemSnapshot[];
}

export interface CodexPlanningRequest {
  mode: CodexPlanningMode;
  horizon: CodexPlanningHorizon;
  today: string;
  timeZone: string;
  additionalInstructions: string;
  includeEmail: boolean;
  tasks: CodexPlanningTaskSnapshot[];
  projects: CodexPlanningProjectSnapshot[];
  days: CodexPlanningDaySnapshot[];
  gitlabPortfolio: CodexPlanningGitlabPortfolioSnapshot;
  /** Temporary review context; never persisted or applied automatically. */
  replan?: CodexReplanContext;
}

export const CODEX_REPLAN_BATCH_SIZE = 10;
export interface CodexReplanContext {
  requestId: string;
  taskIds: string[];
  earliestDay: string;
  stagedPlans: Array<{ taskId: string; day: string | null }>;
}

export interface CodexPlanningRecommendation {
  taskId: string;
  taskTitle: string;
  scheduledDay: string;
  scheduledStart: string | null;
  reason: string;
  priority: 'high' | 'medium' | 'low';
}

export interface CodexPlanningSuggestedTask {
  title: string;
  source: string;
  reason: string;
  description: string;
  projectId: string | null;
  timeEstimateMinutes: number | null;
  dueDay: string | null;
}

export interface CodexPlanningTaskUpdate {
  taskId: string;
  taskTitle: string;
  reason: string;
  title: string | null;
  notes: string | null;
  timeEstimateMinutes: number | null;
  deadlineDay: string | null;
  scheduleAction: 'keep' | 'unschedule';
  todayMembership: 'keep' | 'add' | 'remove';
}

export interface CodexPlanningTaskDeletion {
  taskId: string;
  taskTitle: string;
  retainedTaskId: string;
  retainedTaskTitle: string;
  reason: string;
  timeSpentMinutes: number;
  hasNotes: boolean;
  subTaskCount: number;
}

export interface CodexPlanningProposal {
  title: string;
  summary: string;
  recommendations: CodexPlanningRecommendation[];
  taskUpdates: CodexPlanningTaskUpdate[];
  taskDeletions: CodexPlanningTaskDeletion[];
  suggestedTasks: CodexPlanningSuggestedTask[];
  warnings: string[];
}

export interface CodexPlanningStatus {
  available: boolean;
  signedIn: boolean;
  accountLabel: string | null;
  emailAvailable: boolean;
  calendarAvailable: boolean;
  hiveMemoryAvailable: boolean;
  message: string | null;
}

export interface CodexPlanningLoginResult {
  success: boolean;
  message: string | null;
}

export interface CodexPlanningTurnResult {
  sessionId: string;
  proposal: CodexPlanningProposal;
}

export interface CodexPlanningFeedbackRequest {
  sessionId: string;
  feedback: string;
}

export type CodexChatContextMode = 'auto' | 'general' | 'workspace';

export interface CodexChatReasoningEffortOption {
  id: string;
  description: string;
}

export interface CodexChatModelOption {
  id: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: CodexChatReasoningEffortOption[];
}

export interface CodexChatModeOption {
  id: string;
  displayName: string;
  model: string | null;
  reasoningEffort: string | null;
}

export interface CodexChatOptions {
  models: CodexChatModelOption[];
  modes: CodexChatModeOption[];
}

export interface CodexChatSettings {
  model: string | null;
  reasoningEffort: string | null;
  mode: string | null;
  contextMode: CodexChatContextMode;
}

export interface CodexChatLocalTaskSnapshot {
  id: string;
  title: string;
  projectId: string;
  projectTitle: string | null;
  created: number;
  isDone: boolean;
  parentId: string | null;
  subTaskCount: number;
  timeSpentMinutes: number;
  hasNotes: boolean;
  dueDay: string | null;
  dueWithTime: number | null;
  repeatCfgId: string | null;
  issueType: string | null;
  issueId: string | null;
  issueProviderId: string | null;
}

export interface CodexChatLocalContext {
  capturedAt: string;
  tasks: CodexChatLocalTaskSnapshot[];
  projects: Array<{ id: string; title: string }>;
}

export interface CodexChatRequest {
  message: string;
  localContext: CodexChatLocalContext;
  context: CodexPlanningRequest | null;
  settings: CodexChatSettings;
  workflow?: 'work-inbox-review';
}

export interface CodexChatTurnResult {
  message: string;
  proposal: CodexPlanningProposal;
}

export type CodexChatProgressPhase =
  | 'preparing'
  | 'reconciling'
  | 'source'
  | 'analyzing'
  | 'writing';

export interface CodexChatProgressUpdate {
  phase: CodexChatProgressPhase;
  source?: string;
}

export interface CodexChatTokenUsage {
  totalTokens: number;
  contextTokens: number;
  contextWindow: number | null;
  remainingContextTokens: number | null;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export type CodexAgentWorkerStatus =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'needs_review'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type CodexAgentRunStatus =
  | 'planning'
  | 'planned'
  | 'preparing'
  | 'running'
  | 'needs_review'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface CodexAgentRunIssue {
  taskId: string;
  taskTitle: string;
  taskNotes: string;
  projectTitle: string | null;
  issueId: string;
  issueProviderId: string;
  gitlabProjectPath: string;
}

export interface CodexAgentRepositoryMapping {
  gitlabProjectPath: string;
  repositoryPath: string;
  baseBranch: string;
}

export interface CodexAgentRunPlanRequest {
  title: string;
  instructions: string;
  issues: CodexAgentRunIssue[];
  repositories: CodexAgentRepositoryMapping[];
  model: string | null;
  reasoningEffort: string | null;
}

export interface CodexAgentWorkerPlan {
  id: string;
  taskId: string;
  issueId: string;
  title: string;
  objective: string;
  prompt: string;
  gitlabProjectPath: string;
  repositoryPath: string;
  baseBranch: string;
  dependsOn: string[];
  /** Relative files/directories owned by this worker; absent means exclusive repository use. */
  fileScopes?: string[];
}

export interface CodexAgentWorkerState extends CodexAgentWorkerPlan {
  status: CodexAgentWorkerStatus;
  statusMessage: string;
  branchName: string | null;
  worktreePath: string | null;
  threadId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  result: string | null;
  error: string | null;
  changedFiles: string[];
}

export interface CodexAgentRunState {
  id: string;
  title: string;
  summary: string;
  instructions: string;
  status: CodexAgentRunStatus;
  createdAt: string;
  updatedAt: string;
  model: string | null;
  reasoningEffort: string | null;
  workers: CodexAgentWorkerState[];
  /** Optional for runs saved before continuing coordinator sessions were introduced. */
  coordinator?: {
    threadId: string | null;
    status: 'ready' | 'thinking' | 'needs_review' | 'failed' | 'interrupted';
    summary: string;
    error: string | null;
    reviewedWorkerIds: string[];
  };
}

export interface CodexAgentRunOverview {
  runs: CodexAgentRunState[];
  repositories: CodexAgentRepositoryMapping[];
}

export interface CodexAccountUsageWindow {
  usedPercent: number;
  remainingPercent: number;
  windowDurationMins: number;
  resetsAt: number;
}

export interface CodexAccountUsage {
  ordinaryUsageAllowed: boolean;
  windows: CodexAccountUsageWindow[];
  hasCredits: boolean;
  unlimitedCredits: boolean;
}

/** Transient comment research; never a task mutation or a posting instruction. */
export interface CodexIssueCommentRequest {
  requestId: string;
  context: CodexPlanningRequest;
  issue: {
    taskId: string;
    ref: string;
    url: string;
    title: string;
    description: string;
    comments: {
      author: string;
      body: string;
      createdAt: string;
      threadId: string;
      internal: boolean;
    }[];
    replyTo: string | null;
  };
  existingDraft: string;
  workEvidence: string[];
  warnings: string[];
}

export interface CodexIssueCommentDraft {
  comment: string;
  rationale: string;
  sources: { label: string; url: string | null }[];
  warnings: string[];
}

export interface CodexPlanningApi {
  draftIssueComment(request: CodexIssueCommentRequest): Promise<CodexIssueCommentDraft>;
  getStatus(): Promise<CodexPlanningStatus>;
  login(): Promise<CodexPlanningLoginResult>;
  createPlan(request: CodexPlanningRequest): Promise<CodexPlanningTurnResult>;
  refinePlan(request: CodexPlanningFeedbackRequest): Promise<CodexPlanningTurnResult>;
  endSession(sessionId: string): Promise<void>;
  getChatOptions(): Promise<CodexChatOptions>;
  getAccountUsage(): Promise<CodexAccountUsage | null>;
  sendChatMessage(request: CodexChatRequest): Promise<CodexChatTurnResult>;
  onChatProgress(listener: (progress: CodexChatProgressUpdate) => void): () => void;
  onChatTokenUsage(listener: (usage: CodexChatTokenUsage) => void): void;
  resetChat(): Promise<void>;
  getAgentRuns(): Promise<CodexAgentRunOverview>;
  createAgentRunPlan(request: CodexAgentRunPlanRequest): Promise<CodexAgentRunState>;
  launchAgentRun(runId: string): Promise<CodexAgentRunState>;
  cancelAgentRun(runId: string): Promise<CodexAgentRunState>;
  cancelAgentWorker(runId: string, workerId: string): Promise<CodexAgentRunState>;
  cancel(replanRequestId?: string): Promise<void>;
}
