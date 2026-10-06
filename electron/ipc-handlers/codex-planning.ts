import { ipcMain } from 'electron';
import { codexPlanningService } from '../codex-planning.service';
import { IPC } from '../shared-with-frontend/ipc-events.const';
import {
  CodexChatRequest,
  CodexPlanningFeedbackRequest,
  CodexPlanningRequest,
} from '../shared-with-frontend/codex-planning.model';

export const initCodexPlanningIpc = (): void => {
  ipcMain.handle(IPC.CODEX_PLANNING_STATUS, () => codexPlanningService.getStatus());
  ipcMain.handle(IPC.CODEX_PLANNING_LOGIN, () => codexPlanningService.login());
  ipcMain.handle(
    IPC.CODEX_PLANNING_CREATE_PLAN,
    (_event, request: CodexPlanningRequest) => codexPlanningService.createPlan(request),
  );
  ipcMain.handle(
    IPC.CODEX_PLANNING_REFINE_PLAN,
    (_event, request: CodexPlanningFeedbackRequest) =>
      codexPlanningService.refinePlan(request),
  );
  ipcMain.handle(IPC.CODEX_PLANNING_END_SESSION, (_event, sessionId: string) =>
    codexPlanningService.endSession(sessionId),
  );
  ipcMain.handle(IPC.CODEX_PLANNING_CANCEL, () => codexPlanningService.cancel());
  ipcMain.handle(IPC.CODEX_CHAT_OPTIONS, () => codexPlanningService.getChatOptions());
  ipcMain.handle(IPC.CODEX_CHAT_SEND_MESSAGE, (_event, request: CodexChatRequest) =>
    codexPlanningService.sendChatMessage(request),
  );
  ipcMain.handle(IPC.CODEX_CHAT_RESET, () => codexPlanningService.resetChat());
};
