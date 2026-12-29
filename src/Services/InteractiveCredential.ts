import { spawn } from "child_process";
import type { AccessToken } from "@azure/identity";
import { AccountInfo, AuthenticationResult, Configuration, PublicClientApplication } from "@azure/msal-node";
import { findParentWindow } from "../utils/parentWindow";

/** What this file uses of MSAL's PublicClientApplication; the tests supply their own. */
export interface SignInApp {
  getAllAccounts(): Promise<AccountInfo[]>;
  acquireTokenSilent(request: { scopes: string[]; account: AccountInfo }): Promise<AuthenticationResult>;
  acquireTokenInteractive(request: {
    scopes: string[];
    openBrowser: (url: string) => Promise<void>;
    successTemplate: string;
    errorTemplate: string;
    windowHandle?: Buffer;
  }): Promise<AuthenticationResult>;
}

export interface InteractiveCredentialOptions {
  /** Application (client) ID of the app registration the user signs in to. */
  clientId: string;
  /** Tenant the Azure DevOps organization belongs to; only its accounts can sign in. */
  tenantId: string;
}

/** How long a sign-in window may stay open before the tool call gives up. */
export const SIGN_IN_TIMEOUT_MS = 3 * 60 * 1000;
/** After a cancelled or failed sign-in, how long calls fail at once instead of opening another window. */
export const RETRY_PAUSE_MS = 30 * 1000;
/** How long the program that opens the browser has to report that it couldn't. */
const LAUNCH_GRACE_MS = 5 * 1000;

/**
 * Signs the user in with a Microsoft sign-in window, like the Office apps do.
 *
 * On Windows it uses the account manager built into Windows (WAM): it can use the account the user is
 * signed in to Windows with, and it remembers the account, so later sessions open no window. Where that
 * isn't available the browser opens instead, and the sign-in lasts as long as this process.
 * Nothing is written to disk here.
 */
export class InteractiveCredential {
  private app: SignInApp | undefined;
  private account: AccountInfo | undefined;
  private failure: { message: string; at: number } | undefined;
  private attempt: SignInAttempt | undefined;

  constructor(
    private readonly options: InteractiveCredentialOptions,
    private readonly createApp: (options: InteractiveCredentialOptions) => SignInApp = createSignInApp,
    private readonly findWindow: () => Promise<Buffer | undefined> = findParentWindow,
    private readonly openUrl: (url: string) => Promise<void> = openBrowser
  ) {}

  public async getToken(scope: string): Promise<AccessToken> {
    const scopes = [scope];
    this.app ??= this.createApp(this.options);
    const silent = await this.trySilently(this.app, scopes);
    return this.keep(silent ?? (await this.openWindow(this.app, scopes)));
  }

  /** A token for the account used before, or undefined when the user has to sign in. */
  private async trySilently(app: SignInApp, scopes: string[]): Promise<AuthenticationResult | undefined> {
    try {
      if (!this.account) {
        // With several accounts from the tenant it isn't clear which one to use, so the window asks.
        const tenantId = this.options.tenantId.toLowerCase();
        const known = (await app.getAllAccounts()).filter((account) => account.tenantId.toLowerCase() === tenantId);
        if (known.length !== 1) return undefined;
        this.account = known[0];
      }
      return await app.acquireTokenSilent({ scopes, account: this.account });
    } catch {
      // Expired, revoked, or the tenant asks for more, such as MFA: the window handles all of these.
      return undefined;
    }
  }

  private async openWindow(app: SignInApp, scopes: string[]): Promise<AuthenticationResult> {
    // Claude often retries a failed call at once; that must not put window after window on the screen.
    if (this.failure && Date.now() - this.failure.at < RETRY_PAUSE_MS) {
      throw new Error(this.failure.message);
    }
    this.failure = undefined;
    // An earlier window that nobody answered can still be open: wait for that one, don't add a second.
    const attempt = (this.attempt ??= this.startAttempt(app, scopes));
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SignInTimeout()), SIGN_IN_TIMEOUT_MS);
    });
    try {
      return await Promise.race([attempt.result, timeout]);
    } catch (error) {
      if (error instanceof SignInTimeout) void attempt.cancel();
      this.failure = { message: signInProblem(error), at: Date.now() };
      throw new Error(this.failure.message);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Opens the window or the browser. The attempt stays in `this.attempt` until it has really ended. */
  private startAttempt(app: SignInApp, scopes: string[]): SignInAttempt {
    let browserUrl: string | undefined;
    const signIn = async (): Promise<AuthenticationResult> => {
      // Puts the sign-in window in front of the one the user is looking at.
      const windowHandle = await this.findWindow();
      console.error(`Opening a Microsoft sign-in window for Azure DevOps${windowHandle ? "" : "; it may be behind other windows"}.`);
      return app.acquireTokenInteractive({
        scopes,
        openBrowser: async (url) => {
          await this.openUrl(url);
          browserUrl = url;
        },
        successTemplate: "You are signed in to Azure DevOps. You can close this tab and go back to Claude.",
        errorTemplate: "The sign-in did not work. Close this tab, go back to Claude and try again.",
        windowHandle
      });
    };
    const attempt: SignInAttempt = {
      result: signIn(),
      // MSAL can't close the Windows window. In the browser a closed tab would never end the attempt.
      cancel: async () => {
        if (browserUrl) await endBrowserSignIn(browserUrl);
      }
    };
    const ended = () => {
      if (this.attempt === attempt) this.attempt = undefined;
    };
    attempt.result.then((result) => {
      // Also when the tool call has given up already: the next call then needs no window.
      this.account = result.account ?? this.account;
      ended();
    }, ended);
    return attempt;
  }

  private keep(result: AuthenticationResult): AccessToken {
    this.account = result.account ?? this.account;
    // Without an expiry the token is used for this call only.
    return { token: result.accessToken, expiresOnTimestamp: result.expiresOn?.getTime() ?? 0 };
  }
}

interface SignInAttempt {
  result: Promise<AuthenticationResult>;
  cancel(): Promise<void>;
}

class SignInTimeout extends Error {}

/** The reason in words for the user. MSAL's own text can hold account details, so only its code is used. */
function signInProblem(error: unknown): string {
  const retry = "Ask the user before trying again; the next attempt opens the window again.";
  if (error instanceof SignInTimeout) {
    return "Nobody finished the Microsoft sign-in for Azure DevOps in time. Its window may still be open: ask the user to finish or close it before trying again.";
  }
  if (error instanceof BrowserLaunchError) {
    return `The browser could not be opened for the Microsoft sign-in to Azure DevOps. ${retry}`;
  }
  const code = String((error as { errorCode?: unknown })?.errorCode ?? "").replace(/[^\w.-]/g, "").slice(0, 60);
  if (code === "user_canceled" || code === "access_denied") {
    return `The Microsoft sign-in for Azure DevOps was cancelled. ${retry}`;
  }
  return `The Microsoft sign-in for Azure DevOps failed${code ? ` (${code})` : ""}. ${retry}`;
}

function createSignInApp({ clientId, tenantId }: InteractiveCredentialOptions): SignInApp {
  const configuration: Configuration = {
    auth: { clientId, authority: `https://login.microsoftonline.com/${tenantId}` }
  };
  // Only the Windows files are in the package; elsewhere the browser is used.
  if (process.platform === "win32") {
    try {
      // Loaded here rather than imported, so a PC where it doesn't load can still use the browser.
      const { NativeBrokerPlugin } = require("@azure/msal-node-extensions") as typeof import("@azure/msal-node-extensions");
      const nativeBrokerPlugin = new NativeBrokerPlugin();
      if (nativeBrokerPlugin.isBrokerAvailable) configuration.broker = { nativeBrokerPlugin };
    } catch {
      // The component doesn't load on this PC: use the browser.
    }
  }
  if (!configuration.broker) console.error("The Windows sign-in window isn't available; the browser is used instead.");
  return new PublicClientApplication(configuration);
}

/** Opens the user's default browser. No shell is involved, so nothing in the URL can be run. */
async function openBrowser(url: string): Promise<void> {
  if (!url.startsWith("https://")) throw new Error("Unexpected sign-in address");
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  await launchBrowserCommand(command as string, args as string[]);
}

export class BrowserLaunchError extends Error {}

/**
 * Starts the program that opens the browser, and fails when that program does. One still running after
 * `graceMs` counts as a success: xdg-open can stay for as long as the browser it started.
 */
export async function launchBrowserCommand(command: string, args: string[], graceMs = LAUNCH_GRACE_MS): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    let timer: NodeJS.Timeout | undefined;
    const settle = (opened: boolean) => {
      clearTimeout(timer);
      child.unref();
      if (opened) resolve();
      else reject(new BrowserLaunchError());
    };
    child.once("error", () => settle(false));
    child.once("exit", (code) => settle(code === 0));
    child.once("spawn", () => {
      timer = setTimeout(() => settle(true), graceMs);
    });
  });
}

/** Ends MSAL's wait for the browser, with the answer a sign-in page gives when the user declines. */
async function endBrowserSignIn(signInUrl: string): Promise<void> {
  const parameters = new URL(signInUrl).searchParams;
  try {
    // MSAL listens on this address for the answer.
    const { port } = new URL(parameters.get("redirect_uri") ?? "");
    await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      body: new URLSearchParams({ error: "access_denied", state: parameters.get("state") ?? "" }),
      signal: AbortSignal.timeout(5000)
    });
  } catch {
    // It has stopped listening, so the attempt has already ended.
  }
}
