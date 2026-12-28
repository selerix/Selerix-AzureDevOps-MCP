import { toHandle } from '../src/utils/parentWindow';
import { InteractiveCredential, RETRY_PAUSE_MS, SIGN_IN_TIMEOUT_MS } from '../src/Services/InteractiveCredential';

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

describe('InteractiveCredential', () => {
  let app: { getAllAccounts: jest.Mock; acquireTokenSilent: jest.Mock; acquireTokenInteractive: jest.Mock };
  let credential: InteractiveCredential;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    app = {
      getAllAccounts: jest.fn(async () => []),
      acquireTokenSilent: jest.fn(async () => result('silent')),
      acquireTokenInteractive: jest.fn(async () => result('window'))
    };
    credential = new InteractiveCredential(OPTIONS, () => app as any, async () => WINDOW);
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

  it('reports the error code but never the error text, which can name the account', async () => {
    app.acquireTokenInteractive.mockRejectedValueOnce(
      Object.assign(new Error('AADSTS50020: user@contoso.invalid'), { errorCode: 'invalid_grant' })
    );
    const error: Error = await credential.getToken(SCOPE).then(() => new Error('no error'), (e) => e);
    expect(error.message).toMatch(/failed \(invalid_grant\)/);
    expect(error.message).not.toMatch(/contoso/);
  });
});
