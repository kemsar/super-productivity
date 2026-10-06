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
}

export interface CodexChatTurnResult {
  message: string;
  proposal: CodexPlanningProposal;
}

export interface CodexPlanningApi {
  getStatus(): Promise<CodexPlanningStatus>;
  login(): Promise<CodexPlanningLoginResult>;
  createPlan(request: CodexPlanningRequest): Promise<CodexPlanningTurnResult>;
  refinePlan(request: CodexPlanningFeedbackRequest): Promise<CodexPlanningTurnResult>;
  endSession(sessionId: string): Promise<void>;
  getChatOptions(): Promise<CodexChatOptions>;
  sendChatMessage(request: CodexChatRequest): Promise<CodexChatTurnResult>;
  resetChat(): Promise<void>;
  cancel(): Promise<void>;
}
