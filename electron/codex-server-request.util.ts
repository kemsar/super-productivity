/** Planning is read-only and cannot leave a server request waiting for absent UI. */
export const planningServerResponse = (
  id: string | number,
  method: string,
): Record<string, unknown> => {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { id, result: { decision: 'decline' } };
    case 'item/permissions/requestApproval':
      return { id, result: { permissions: {}, scope: 'turn' } };
    case 'item/tool/requestUserInput':
      return { id, result: { answers: {} } };
    case 'mcpServer/elicitation/request':
      return { id, result: { action: 'decline', content: null } };
    default:
      return {
        id,
        error: {
          code: -32601,
          message:
            'This request is unavailable in read-only planning. Continue with available evidence and report the gap.',
        },
      };
  }
};
