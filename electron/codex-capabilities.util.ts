import {
  ConnectedApp,
  McpServerCapability,
  parseConnectedApps,
  parseMcpServers,
} from './codex-chat.util';

export type CodexCapabilityRequest = (
  method: string,
  params?: unknown,
) => Promise<unknown>;

export const getInstalledApps = async (
  request: CodexCapabilityRequest,
  threadId?: string,
): Promise<ConnectedApp[]> =>
  parseConnectedApps(
    await request('app/installed', {
      threadId: threadId ?? null,
      forceRefresh: false,
    }),
  );

export const getMcpServers = async (
  request: CodexCapabilityRequest,
  threadId?: string,
): Promise<McpServerCapability[]> =>
  parseMcpServers(
    await request('mcpServerStatus/list', {
      detail: 'toolsAndAuthOnly',
      threadId: threadId ?? null,
    }),
  );

export const getHiveMemoryAvailability = async (
  request: CodexCapabilityRequest,
  threadId?: string,
): Promise<boolean> =>
  (await getMcpServers(request, threadId)).some((server) =>
    /^hive[-_]memory$/i.test(server.name),
  );
