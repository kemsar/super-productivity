import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { codexAgentRunService } from '../codex-agent-run.service';
import {
  codexPlanningService,
  CodexNotificationListener,
} from '../codex-planning.service';
import {
  codexChatProgressFromNotification,
  codexChatTokenUsageFromNotification,
} from '../codex-chat-progress.util';
import { IPC } from '../shared-with-frontend/ipc-events.const';
import {
  CodexIssueCommentRequest,
  CodexAgentRunPlanRequest,
  CodexChatRequest,
  CodexPlanningFeedbackRequest,
  CodexPlanningRequest,
} from '../shared-with-frontend/codex-planning.model';

const progressListener =
  (event: IpcMainInvokeEvent): CodexNotificationListener =>
  (notification) => {
    if (event.sender.isDestroyed()) return;
    const progress = codexChatProgressFromNotification(notification);
    if (progress) event.sender.send(IPC.CODEX_CHAT_PROGRESS, progress);
    const usage = codexChatTokenUsageFromNotification(notification);
    if (usage) event.sender.send(IPC.CODEX_CHAT_TOKEN_USAGE, usage);
  };

export const initCodexPlanningIpc = (): void => {
  ipcMain.handle(
    IPC.CODEX_ISSUE_COMMENT_DRAFT,
    (event, request: CodexIssueCommentRequest) =>
      codexPlanningService.draftIssueComment(request, progressListener(event)),
  );
  ipcMain.handle(IPC.CODEX_PLANNING_STATUS, () => codexPlanningService.getStatus());
  ipcMain.handle(IPC.CODEX_PLANNING_LOGIN, () => codexPlanningService.login());
  ipcMain.handle(IPC.CODEX_PLANNING_CREATE_PLAN, (event, request: CodexPlanningRequest) =>
    codexPlanningService.createPlan(request, progressListener(event)),
  );
  ipcMain.handle(
    IPC.CODEX_PLANNING_REFINE_PLAN,
    (event, request: CodexPlanningFeedbackRequest) =>
      codexPlanningService.refinePlan(request, progressListener(event)),
  );
  ipcMain.handle(IPC.CODEX_PLANNING_END_SESSION, (_event, sessionId: string) =>
    codexPlanningService.endSession(sessionId),
  );
  ipcMain.handle(IPC.CODEX_PLANNING_CANCEL, (_event, requestId?: string) =>
    codexPlanningService.cancel(requestId),
  );
  ipcMain.handle(IPC.CODEX_CHAT_OPTIONS, () => codexPlanningService.getChatOptions());
  ipcMain.handle(IPC.CODEX_ACCOUNT_USAGE, () => codexPlanningService.getAccountUsage());
  ipcMain.handle(IPC.CODEX_CHAT_SEND_MESSAGE, (event, request: CodexChatRequest) =>
    codexPlanningService.sendChatMessage(request, progressListener(event)),
  );
  ipcMain.handle(IPC.CODEX_CHAT_RESET, () => codexPlanningService.resetChat());
  ipcMain.handle(IPC.CODEX_AGENT_RUN_LIST, () => codexAgentRunService.getOverview());
  ipcMain.handle(IPC.CODEX_AGENT_RUN_PLAN, (_event, request: CodexAgentRunPlanRequest) =>
    codexAgentRunService.createPlan(request),
  );
  ipcMain.handle(IPC.CODEX_AGENT_RUN_LAUNCH, (_event, runId: string) =>
    codexAgentRunService.launchRun(runId),
  );
  ipcMain.handle(IPC.CODEX_AGENT_RUN_CANCEL, (_event, runId: string) =>
    codexAgentRunService.cancelRun(runId),
  );
  ipcMain.handle(
    IPC.CODEX_AGENT_WORKER_CANCEL,
    (_event, runId: string, workerId: string) =>
      codexAgentRunService.cancelWorker(runId, workerId),
  );
};
