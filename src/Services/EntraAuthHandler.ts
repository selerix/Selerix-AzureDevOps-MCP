import * as http from "http";
import { AccessToken, DefaultAzureCredential, TokenCredential } from "@azure/identity";
import * as VsoBaseInterfaces from "azure-devops-node-api/interfaces/common/VsoBaseInterfaces";
import { IRequestHandler } from "azure-devops-node-api/interfaces/common/VsoBaseInterfaces";
import * as azdev from "azure-devops-node-api";

export class EntraAuthHandler implements IRequestHandler {
  private token: AccessToken | undefined;
  private readonly credential: Pick<TokenCredential, "getToken">;
  private readonly scope: string =
    "499b84ac-1321-427f-aa17-267ca6975798/.default";

  private authHandler: IRequestHandler | undefined;
  private pendingToken: Promise<void> | undefined;

  /** Uses an existing sign-in (Azure CLI, Azure PowerShell, ...) unless another credential is given. */
  constructor(credential: Pick<TokenCredential, "getToken"> = new DefaultAzureCredential()) {
    this.credential = credential;
  }

  private isTokenExpired(): boolean {
    const currentTime = new Date().getTime();
    // Check if the token is expired or will expire in the next 60 seconds
    return this.token!.expiresOnTimestamp <= currentTime + 60000;
  }

  /**
   * Gets a new token when there is none or the current one has expired. Requests that arrive while a
   * new token is on its way wait for the same one, so the Azure CLI isn't started once per request.
   */
  public async ensureToken(): Promise<void> {
    if (this.token && !this.isTokenExpired()) {
      return;
    }
    if (!this.pendingToken) {
      this.pendingToken = this.requestToken().finally(() => {
        this.pendingToken = undefined;
      });
    }
    await this.pendingToken;
  }

  private async requestToken(): Promise<void> {
    const token = await this.credential.getToken(this.scope);
    if (!token) {
      throw new Error("The Microsoft Entra sign-in returned no token.");
    }
    this.token = token;
    this.authHandler = azdev.getHandlerFromToken(this.token.token);
  }

  public prepareRequest(options: VsoBaseInterfaces.IRequestOptions): void {
    if (this.authHandler) {
      this.authHandler.prepareRequest(options);
    }
    // If no authHandler, the request will be sent unauthenticated.
    // If it fails with 401, canHandleAuthentication and handleAuthentication will be invoked.
  }

  /**
   * Azure DevOps answers an expired token with a 401. Only that case is handled here: a 401 for the
   * current, still valid token means the account has no access, and a new token wouldn't change that.
   */
  public canHandleAuthentication(
    response: VsoBaseInterfaces.IHttpClientResponse
  ): boolean {
    if (response.message.statusCode !== 401) {
      return false;
    }
    const resend = !this.token || this.isTokenExpired() || this.wasSentWithOlderToken(response);
    if (resend) {
      // Nobody reads this answer once the request is sent again, and unread it would keep its connection open.
      response.message.resume();
    }
    return resend;
  }

  /** True when another request has renewed the token since this one was sent. */
  private wasSentWithOlderToken(response: VsoBaseInterfaces.IHttpClientResponse): boolean {
    // Node sets `req` on a client response; the type doesn't declare it.
    const request = (response.message as { req?: http.ClientRequest }).req;
    const sent = request?.getHeader("authorization");
    return typeof sent === "string" && sent !== `Bearer ${this.token!.token}`;
  }

  /**
   * Renews the token and sends the request again, once. The library's own bearer handler can't do
   * this, so without it every call fails about an hour after the server started.
   */
  public async handleAuthentication(
    httpClient: VsoBaseInterfaces.IHttpClient,
    requestInfo: VsoBaseInterfaces.IRequestInfo,
    objs: any
  ): Promise<VsoBaseInterfaces.IHttpClientResponse> {
    await this.ensureToken();
    if (objs && typeof objs !== "string") {
      // The rejected request has already read the stream, so it can't be sent again.
      throw new Error("The Azure DevOps sign-in expired during the upload and has been renewed. Try the upload again.");
    }
    this.prepareRequest(requestInfo.options);
    return httpClient.requestRaw(requestInfo, objs);
  }
}
