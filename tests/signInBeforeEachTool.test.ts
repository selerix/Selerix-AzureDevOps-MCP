import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getAzureDevOpsConfig } from '../src/config';
import { signInBeforeEachTool } from '../src/utils/signInBeforeEachTool';

describe('signInBeforeEachTool', () => {
  async function connect(ensureToken: () => Promise<void>, run: jest.Mock) {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    signInBeforeEachTool(server, { ensureToken });
    server.tool('echo', 'Echo', { text: z.string() }, async ({ text }) => {
      run(text);
      return { content: [{ type: 'text', text }] };
    });
    // A tool without parameters: its handler gets the request's details as the only argument.
    server.tool('ping', 'Ping', async () => {
      run('ping');
      return { content: [] };
    });
    const client = new Client({ name: 'client', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }

  it('signs in when a tool is called, not when tools are listed', async () => {
    const order: string[] = [];
    const run = jest.fn((text) => order.push(text));
    const client = await connect(async () => { order.push('sign-in'); }, run);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['echo', 'ping']);
    expect(order).toEqual([]);
    const answer = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(answer.content).toEqual([{ type: 'text', text: 'hi' }]);
    expect(order).toEqual(['sign-in', 'hi']);
  });

  it('does not run the tool when the sign-in fails, and returns the reason', async () => {
    const run = jest.fn();
    const client = await connect(async () => { throw new Error('The sign-in was cancelled.'); }, run);
    const answer = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer.content)).toContain('The sign-in was cancelled.');
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['echo', { text: 'hi' }],
    ['ping', {}]
  ])('does not run %s when the client cancels while the sign-in is open', async (name, args) => {
    let finishSignIn: () => void = () => undefined;
    let signInStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (signInStarted = resolve));
    const run = jest.fn();
    const client = await connect(() => new Promise<void>((resolve) => { finishSignIn = resolve; signInStarted(); }), run);
    const abort = new AbortController();
    const call = expect(client.callTool({ name, arguments: args }, undefined, { signal: abort.signal })).rejects.toThrow();
    await started;
    abort.abort();
    await call;
    await new Promise((resolve) => setImmediate(resolve)); // the cancellation reaches the server
    finishSignIn();
    await new Promise((resolve) => setImmediate(resolve)); // the server would run the tool now
    expect(run).not.toHaveBeenCalled();
  });
});

describe('AZURE_DEVOPS_AUTH_TYPE=interactive', () => {
  const saved = process.env;
  const ID = '22222222-2222-2222-2222-222222222222';
  const configure = (extra: Record<string, string>) => {
    process.env = {
      AZURE_DEVOPS_ORG_URL: 'https://dev.azure.com/contoso', AZURE_DEVOPS_PROJECT: 'Demo',
      AZURE_DEVOPS_AUTH_TYPE: 'interactive', AZURE_DEVOPS_ENTRA_CLIENT_ID: ID, AZURE_DEVOPS_ENTRA_TENANT_ID: ID, ...extra
    };
    return getAzureDevOpsConfig();
  };
  afterEach(() => { process.env = saved; });

  it('needs no PAT', () => {
    expect(configure({}).auth).toEqual({ type: 'interactive', clientId: ID, tenantId: ID });
  });
  it.each([
    ['AZURE_DEVOPS_ENTRA_CLIENT_ID', ''],
    ['AZURE_DEVOPS_ENTRA_TENANT_ID', 'contoso/../common']
  ])('rejects %s=%j', (name, value) => {
    expect(() => configure({ [name]: value })).toThrow(/both GUIDs/);
  });
  it('is not offered for on-premises servers', () => {
    expect(() => configure({ AZURE_DEVOPS_IS_ON_PREMISES: 'true' })).toThrow(/not supported for on-premises/);
  });
});
