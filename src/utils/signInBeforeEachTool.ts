import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * Makes every tool registered on `server` after this call wait for a valid token before it runs. The
 * Azure DevOps client adds the token to a request synchronously, so it can't wait for a sign-in itself.
 * A failed sign-in becomes the tool's error, which the client shows to the user.
 */
export function signInBeforeEachTool(server: McpServer, signIn: { ensureToken(): Promise<void> }): void {
  const register = server.tool.bind(server) as (...args: unknown[]) => unknown;
  (server as { tool: unknown }).tool = (...args: unknown[]) => {
    const handler = args[args.length - 1] as (...handlerArgs: unknown[]) => unknown;
    return register(...args.slice(0, -1), async (...handlerArgs: unknown[]) => {
      await signIn.ensureToken();
      // A sign-in can outlast the client's patience. A tool it has given up on must not run: a write would
      // still happen, and again when retried. The request's details are the last argument.
      (handlerArgs[handlerArgs.length - 1] as { signal: AbortSignal }).signal.throwIfAborted();
      return handler(...handlerArgs);
    });
  };
}
