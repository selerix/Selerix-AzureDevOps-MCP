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

  constructor(
    private readonly options: InteractiveCredentialOptions,
    private readonly createApp: (options: InteractiveCredentialOptions) => SignInApp = createSignInApp,
    private readonly findWindow: () => Promise<Buffer | undefined> = findParentWindow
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
        const known = (await app.getAllAccounts()).filter((account) => account.tenantId === this.options.tenantId);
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
    // Puts the sign-in window in front of the one the user is looking at.
    const windowHandle = await this.findWindow();
    console.error(`Opening a Microsoft sign-in window for Azure DevOps${windowHandle ? "" : "; it may be behind other windows"}.`);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SignInTimeout()), SIGN_IN_TIMEOUT_MS);
    });
    try {
      return await Promise.race([
        app.acquireTokenInteractive({
          scopes,
          openBrowser,
          successTemplate: "You are signed in to Azure DevOps. You can close this tab and go back to Claude.",
          errorTemplate: "The sign-in did not work. Close this tab, go back to Claude and try again.",
          windowHandle
        }),
        timeout
      ]);
    } catch (error) {
      this.failure = { message: signInProblem(error), at: Date.now() };
      throw new Error(this.failure.message);
    } finally {
      clearTimeout(timer);
    }
  }

  private keep(result: AuthenticationResult): AccessToken {
    this.account = result.account ?? this.account;
    // Without an expiry the token is used for this call only.
    return { token: result.accessToken, expiresOnTimestamp: result.expiresOn?.getTime() ?? 0 };
  }
}

class SignInTimeout extends Error {}

/** The reason in words for the user. MSAL's own text can hold account details, so only its code is used. */
function signInProblem(error: unknown): string {
  const retry = "Ask the user before trying again; the next attempt opens the window again.";
  if (error instanceof SignInTimeout) {
    return `Nobody finished the Microsoft sign-in for Azure DevOps in time. ${retry}`;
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
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
