import * as http from 'http';
import { AddressInfo } from 'net';
import { Readable } from 'stream';
import * as azdev from 'azure-devops-node-api';
import { EntraAuthHandler } from '../src/Services/EntraAuthHandler';

const HOUR = 60 * 60 * 1000;

// Runs the handler inside the real azure-devops-node-api client, against a local server that accepts
// one token at a time and answers every other token with a 401, as Azure DevOps does.
describe('EntraAuthHandler', () => {
  let server: http.Server;
  let url: string;
  let accepted: string;
  let requests: { method?: string; token: string; body: string }[];
  let handler: any;
  let getToken: jest.Mock;
  // The first request to this path is answered only after releaseSlow().
  let slow: string;
  let releaseSlow: () => void;
  // The body of every 401.
  let refusal: string;

  const expireToken = () => {
    handler.token.expiresOnTimestamp = Date.now() - 1;
  };
  const client = () => new azdev.WebApi(url, handler).rest;

  beforeEach(async () => {
    accepted = 'token-1';
    requests = [];
    slow = '';
    refusal = '';
    const released = new Promise<void>((resolve) => (releaseSlow = resolve));
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        const token = String(req.headers.authorization || '').replace('Bearer ', '');
        requests.push({ method: req.method, token, body });
        if (req.url === slow) await released;
        res.writeHead(token === accepted ? 200 : 401, { 'content-type': 'application/json' });
        res.end(token === accepted ? '{"ok":true}' : refusal);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;

    let issued = 0;
    getToken = jest.fn(async () => ({ token: 'token-' + ++issued, expiresOnTimestamp: Date.now() + HOUR }));
    handler = new EntraAuthHandler({ getToken });
    await handler.ensureToken();
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('uses one token while it is valid', async () => {
    await client().get(url + '/a');
    await client().get(url + '/b');
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(requests.map((r) => r.token)).toEqual(['token-1', 'token-1']);
  });

  it('renews an expired token and sends the request again, body included', async () => {
    accepted = 'token-2';
    expireToken();
    const response = await client().create(url + '/wiql', { query: 'select' });
    expect(response.statusCode).toBe(200);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(requests.map((r) => [r.method, r.token, JSON.parse(r.body)])).toEqual([
      ['POST', 'token-1', { query: 'select' }],
      ['POST', 'token-2', { query: 'select' }]
    ]);
    // The next request uses the new token at once.
    await client().get(url + '/next');
    expect(requests[2].token).toBe('token-2');
  });

  it('does not leave the connection of the rejected request open', async () => {
    const openSockets = () => process.getActiveResourcesInfo().filter((name) => name === 'TCPSocketWrap').length;
    const before = openSockets();
    accepted = 'token-2';
    // Larger than what Node reads ahead, so the answer stays unfinished unless something reads it.
    refusal = 'x'.repeat(1024 * 1024);
    expireToken();
    expect((await client().get(url + '/a')).statusCode).toBe(200);
    for (let i = 0; i < 40 && openSockets() > before; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(openSockets()).toBe(before);
  });

  it('starts one renewal for requests that fail together', async () => {
    accepted = 'token-2';
    expireToken();
    const responses = await Promise.all(['/a', '/b', '/c'].map((path) => client().get(url + path)));
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it('resends a request whose 401 arrives after another request renewed the token', async () => {
    accepted = 'token-2';
    expireToken();
    slow = '/slow';
    const late = client().get(url + '/slow');
    await client().get(url + '/fast');
    expect(handler.token.token).toBe('token-2');
    releaseSlow();
    expect((await late).statusCode).toBe(200);
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it('does not renew or resend when a valid token is refused', async () => {
    accepted = 'someone-else';
    await expect(client().get(url + '/a')).rejects.toMatchObject({ statusCode: 401 });
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
  });

  it('sends the request again only once when the new token is refused too', async () => {
    accepted = 'someone-else';
    expireToken();
    await expect(client().get(url + '/a')).rejects.toMatchObject({ statusCode: 401 });
    expect(requests).toHaveLength(2);
  });

  it('reports a failed renewal, and tries again on the next request', async () => {
    accepted = 'token-2';
    expireToken();
    getToken.mockRejectedValueOnce(new Error('Please run az login'));
    await expect(client().get(url + '/a')).rejects.toThrow('Please run az login');
    expect((await client().get(url + '/a')).statusCode).toBe(200);
  });

  it('does not resend a stream, but the next attempt has a new token', async () => {
    accepted = 'token-2';
    expireToken();
    const upload = () => client().uploadStream('POST', url + '/attachment', Readable.from([Buffer.from('file')]));
    await expect(upload()).rejects.toThrow(/Try the upload again/);
    expect((await upload()).statusCode).toBe(200);
    expect(requests.map((r) => r.body)).toEqual(['file', 'file']);
  });
});
