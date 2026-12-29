import * as http from 'http';
import { AddressInfo } from 'net';
import { toHandle } from '../src/utils/parentWindow';
import { BrowserLaunchError, InteractiveCredential, launchBrowserCommand, RETRY_PAUSE_MS, SIGN_IN_TIMEOUT_MS } from '../src/Services/InteractiveCredential';

const TENANT = '11111111-1111-1111-1111-111111111111';
const OPTIONS = { clientId: '22222222-2222-2222-2222-222222222222', tenantId: TENANT };
const WINDOW = Buffer.from([1, 2, 3, 4, 0, 0, 0, 0]);
const SCOPE = 'some-resource/.default';
const account = (tenantId: string, name = 'user') => ({ tenantId, homeAccountId: name, username: name + '@contoso.invalid' });
const result = (accessToken: string, from = account(TENANT)) => ({ accessToken, account: from, expiresOn: new Date(5000) });

describe('toHandle', () => {
  it('writes the handle as Windows stores it, and ignores anything else', () => {
    expect(toHandle('131850\r\n')).toEqual(Buffer.from([0x0a, 0x03, 0x02, 0, 0, 0, 0, 0]));
    for (const text of ['', '0', '-1', 'error']) expect(toHandle(text)).toBeUndefined();
  });
});

// Real processes: node stands in for rundll32, open and xdg-open.
describe('launchBrowserCommand', () => {
  const node = (script: string, graceMs?: number) => launchBrowserCommand(process.execPath, ['-e', script], graceMs);

  it('succeeds when the launcher exits without an error', async () => {
    await expect(node('process.exit(0)')).resolves.toBeUndefined();
  });
  it('fails when the launcher exits with an error, as xdg-open does with no browser', async () => {
    await expect(node('process.exit(3)')).rejects.toThrow(BrowserLaunchError);
  });
  it('fails when the launcher does not exist', async () => {
    await expect(launchBrowserCommand('no-such-browser-launcher', [])).rejects.toThrow(BrowserLaunchError);
  });
  it('does not wait for a launcher that stays running with the browser', async () => {
    const started = Date.now();
    await node('setTimeout(() => undefined, 4000)', 200);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('InteractiveCredential', () => {
  let app: { getAllAccounts: jest.Mock; acquireTokenSilent: jest.Mock; acquireTokenInteractive: jest.Mock };
  let credential: InteractiveCredential;
  let openUrl: jest.Mock;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    openUrl = jest.fn(async () => undefined);
    app = {
      getAllAccounts: jest.fn(async () => []),
      acquireTokenSilent: jest.fn(async () => result('silent')),
      acquireTokenInteractive: jest.fn(async () => result('window'))
    };
    credential = new InteractiveCredential(OPTIONS, () => app as any, async () => WINDOW, openUrl);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('opens the window the first time, then renews without one', async () => {
    expect(await credential.getToken(SCOPE)).toEqual({ token: 'window', expiresOnTimestamp: 5000 });
    expect(app.acquireTokenInteractive).toHaveBeenCalledWith(expect.objectContaining({ scopes: [SCOPE], windowHandle: WINDOW }));
    expect((await credential.getToken(SCOPE)).token).toBe('silent');
    expect(app.acquireTokenSilent).toHaveBeenCalledWith({ scopes: [SCOPE], account: account(TENANT) });
    expect(app.acquireTokenInteractive).toHaveBeenCalledTimes(1);
  });

  it('uses the account remembered from an earlier session without a window', async () => {
    app.getAllAccounts.mockResolvedValue([account('another-tenant'), account(TENANT)]);
    expect((await credential.getToken(SCOPE)).token).toBe('silent');
    expect(app.acquireTokenSilent.mock.calls[0][0].account.tenantId).toBe(TENANT);
    expect(app.acquireTokenInteractive).not.toHaveBeenCalled();
  });

  it('recognizes the tenant whatever the case of its ID', async () => {
    const tenant = 'abcdef00-1111-1111-1111-111111111111';
    app.getAllAccounts.mockResolvedValue([account(tenant)]);
    credential = new InteractiveCredential({ ...OPTIONS, tenantId: tenant.toUpperCase() }, () => app as any, async () => WINDOW, openUrl);
    expect((await credential.getToken(SCOPE)).token).toBe('silent');
  });

  it.each([
    ['only accounts from another tenant', [account('another-tenant')]],
    ['several accounts from the tenant', [account(TENANT, 'user'), account(TENANT, 'admin')]]
  ])('opens the window with %s', async (_name, accounts) => {
    app.getAllAccounts.mockResolvedValue(accounts);
    expect((await credential.getToken(SCOPE)).token).toBe('window');
    expect(app.acquireTokenSilent).not.toHaveBeenCalled();
  });

  it('opens the window when the remembered sign-in no longer works', async () => {
    app.getAllAccounts.mockResolvedValue([account(TENANT)]);
    app.acquireTokenSilent.mockRejectedValue(new Error('interaction_required'));
    expect((await credential.getToken(SCOPE)).token).toBe('window');
  });

  it('after a cancelled sign-in, does not open another window at once', async () => {
    jest.useFakeTimers();
    app.acquireTokenInteractive.mockRejectedValueOnce(Object.assign(new Error('x'), { errorCode: 'user_canceled' }));
    await expect(credential.getToken(SCOPE)).rejects.toThrow(/was cancelled/);
    await expect(credential.getToken(SCOPE)).rejects.toThrow(/was cancelled/);
    expect(app.acquireTokenInteractive).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(RETRY_PAUSE_MS + 1);
    expect((await credential.getToken(SCOPE)).token).toBe('window');
  });

  it('gives up on a window nobody answers', async () => {
    jest.useFakeTimers();
    app.acquireTokenInteractive.mockReturnValueOnce(new Promise(() => undefined));
    const pending = expect(credential.getToken(SCOPE)).rejects.toThrow(/in time/);
    await jest.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS + 1);
    await pending;
  });

  describe('after nobody answered the window in time', () => {
    let finish: (value: unknown) => void;
    let close: (error: Error) => void;

    beforeEach(async () => {
      jest.useFakeTimers();
      app.acquireTokenInteractive.mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; close = reject; }));
      const first = expect(credential.getToken(SCOPE)).rejects.toThrow(/may still be open/);
      await jest.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS + 1);
      await first;
      await jest.advanceTimersByTimeAsync(RETRY_PAUSE_MS + 1);
    });

    it('a retry waits for the open window instead of adding another', async () => {
      const retry = credential.getToken(SCOPE);
      await jest.advanceTimersByTimeAsync(1000);
      finish(result('late'));
      expect((await retry).token).toBe('late');
      expect(app.acquireTokenInteractive).toHaveBeenCalledTimes(1);
    });

    it('a sign-in finished in the meantime is used without a window', async () => {
      finish(result('late'));
      await jest.advanceTimersByTimeAsync(0);
      expect((await credential.getToken(SCOPE)).token).toBe('silent');
      expect(app.acquireTokenInteractive).toHaveBeenCalledTimes(1);
    });

    it('a retry opens a new window once the old one is closed', async () => {
      close(Object.assign(new Error('x'), { errorCode: 'user_canceled' }));
      await jest.advanceTimersByTimeAsync(0);
      expect((await credential.getToken(SCOPE)).token).toBe('window');
      expect(app.acquireTokenInteractive).toHaveBeenCalledTimes(2);
    });
  });

  it('ends an unanswered browser sign-in, so its tab cannot block the next one', async () => {
    const answer = new Promise<string>((resolve) => {
      const server = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => { response.end(); server.close(); resolve(`${request.method} ${body}`); });
      });
      server.listen(0, '127.0.0.1', () => {
        const redirect = `http://localhost:${(server.address() as AddressInfo).port}`;
        app.acquireTokenInteractive.mockImplementationOnce(async ({ openBrowser }) => {
          await openBrowser(`https://login.invalid/authorize?state=abc%7C1&redirect_uri=${encodeURIComponent(redirect)}`);
          return new Promise(() => undefined);
        });
        ready();
      });
    });
    let ready: () => void = () => undefined;
    await new Promise<void>((resolve) => { ready = resolve; });
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const first = expect(credential.getToken(SCOPE)).rejects.toThrow(/in time/);
    await jest.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS + 1);
    await first;
    jest.useRealTimers();
    expect(await answer).toBe('POST error=access_denied&state=abc%7C1');
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  it('says at once that the browser could not be opened', async () => {
    openUrl.mockRejectedValueOnce(new BrowserLaunchError());
    app.acquireTokenInteractive.mockImplementationOnce(async ({ openBrowser }) => {
      await openBrowser('https://login.invalid/authorize');
      return result('window');
    });
    await expect(credential.getToken(SCOPE)).rejects.toThrow(/browser could not be opened/);
  });

  it('reports the error code but never the error text, which can name the account', async () => {
    app.acquireTokenInteractive.mockRejectedValueOnce(
      Object.assign(new Error('AADSTS50020: user@contoso.invalid'), { errorCode: 'invalid_grant' })
    );
    const error: Error = await credential.getToken(SCOPE).then(() => new Error('no error'), (e) => e);
    expect(error.message).toMatch(/failed \(invalid_grant\)/);
    expect(error.message).not.toMatch(/contoso/);
  });
});
