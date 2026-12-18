import { openUrl } from "nsh";
import { OAuthCallbackNative, SecureStoreNative, type OAuthClient } from "langnext-native";
import { sha256Hex } from "../../../platform/configuration-crypto";
import { createHttpFetch, type FetchLike, type HttpResponseLike } from "../../../services/http";
import { createLogger } from "../../../services/log";

const AUTH_SCOPE = "sync/google-drive/auth";
const log = createLogger(AUTH_SCOPE);
const TOKEN_ERRORS = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "redirect_uri_mismatch",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
]);

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
export const GOOGLE_OAUTH_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_DRIVE_ABOUT_URL =
  "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)";
export const GOOGLE_OAUTH_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CALLBACK_WAIT_MS = 5 * 60 * 1000;

export type GoogleDriveAuthErrorCode =
  | "not_configured"
  | "secure_store_unavailable"
  | "callback_unavailable"
  | "invalid_state"
  | "denied"
  | "cancelled"
  | "timeout"
  | "exchange_failed"
  | "missing_scope"
  | "missing_refresh_token"
  | "identity_failed"
  | "account_mismatch"
  | "reconnect_required"
  | "invalid_grant"
  | "refresh_failed"
  | "disconnected"
  | "revoke_failed";

export class GoogleDriveAuthError extends Error {
  readonly code: GoogleDriveAuthErrorCode;

  constructor(code: GoogleDriveAuthErrorCode) {
    super(code);
    this.name = "GoogleDriveAuthError";
    this.code = code;
  }
}

export interface DriveAuthDeps {
  client(): OAuthClient | null;
  startCallback(state: string): Promise<{ handle: number; redirectUri: string }>;
  waitCallback(
    handle: number,
    timeoutMs: number,
  ): Promise<{ status: string; code?: string | null }>;
  cancelCallback(handle: number): Promise<boolean>;
  openUrl(url: string): Promise<void>;
  fetchImpl?: FetchLike;
  secureGet(account: string): string | null;
  secureSave(account: string, token: string): void;
  secureRemove(account: string): void;
  secureAvailable(): boolean;
  now(): number;
  /** Optional cancellation signal propagated into OAuth callbacks and token requests. */
  signal?: AbortSignal;
}

export function defaultDriveAuthDeps(): DriveAuthDeps {
  return {
    client: () => OAuthCallbackNative.oauthClient(),
    startCallback: (state) => OAuthCallbackNative.startOauthCallback(state),
    waitCallback: (handle, timeoutMs) => OAuthCallbackNative.waitOauthCallback(handle, timeoutMs),
    cancelCallback: (handle) => OAuthCallbackNative.cancelOauthCallback(handle),
    openUrl: async (url) => {
      await openUrl(url);
    },
    secureGet: (account) => SecureStoreNative.googleRefreshToken(account),
    secureSave: (account, token) => SecureStoreNative.saveGoogleRefreshToken(account, token),
    secureRemove: (account) => SecureStoreNative.removeGoogleRefreshToken(account),
    secureAvailable: () => SecureStoreNative.protectedStoreAvailable(),
    now: () => Date.now(),
  };
}

export interface DriveSession {
  account: string;
  accessToken: string;
  expiresAt: number;
  scope: string;
}

interface TokenResponse {
  accessToken: string;
  expiresIn: number;
  refreshToken: string | null;
  scope: string | null;
}

let activeAccount: string | null = null;
const sessions = new Map<string, DriveSession>();
const refreshing = new Map<string, Promise<DriveSession>>();
const refreshControllers = new Map<string, AbortController>();
const epochs = new Map<string, number>();
const paused = new Set<string>();

function linkSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; controller: AbortController; cleanup(): void } {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(externalSignal?.reason), timeoutMs);
  const onAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    externalSignal?.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    controller,
    cleanup: () => {
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", onAbort);
    },
  };
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new GoogleDriveAuthError("cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new GoogleDriveAuthError("cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function base64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    out += alphabet[a >> 2];
    out += alphabet[((a & 3) << 4) | (b >> 4)];
    if (index + 1 < bytes.length) out += alphabet[((b & 15) << 2) | (c >> 6)];
    if (index + 2 < bytes.length) out += alphabet[c & 63];
  }
  return out;
}

function hexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/** S256 PKCE challenge for one verifier. */
export function drivePkceChallenge(verifier: string): string {
  return base64Url(hexBytes(sha256Hex(verifier)));
}

function randomPkceValue(): string {
  return (crypto.randomUUID() + crypto.randomUUID()).replaceAll("-", "");
}

function includesDriveScope(scope: string | null): boolean {
  return scope !== null && scope.split(/\s+/).includes(GOOGLE_DRIVE_SCOPE);
}

function tokenHttp(deps: DriveAuthDeps, logLabel: string): FetchLike {
  return createHttpFetch({
    scope: AUTH_SCOPE,
    logBodies: false,
    logFailures: false,
    logLabel,
    fetchImpl: deps.fetchImpl,
  });
}

function formBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

async function sendForm(
  deps: DriveAuthDeps,
  logLabel: string,
  url: string,
  fields: Record<string, string>,
): Promise<HttpResponseLike | null> {
  const send = tokenHttp(deps, logLabel);
  const { signal, cleanup } = linkSignal(30_000, deps.signal);
  try {
    return await send(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: formBody(fields),
      redirect: "manual",
      signal,
      logLabel,
    });
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function readJson(
  response: HttpResponseLike | null,
): Promise<Record<string, unknown> | null> {
  if (response === null) return null;
  try {
    const value = await response.json();
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readTokenJson(json: Record<string, unknown>): TokenResponse | null {
  const accessToken = json.access_token;
  const expiresIn = json.expires_in;
  if (typeof accessToken !== "string" || accessToken.length === 0) return null;
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) return null;
  return {
    accessToken,
    expiresIn,
    refreshToken:
      typeof json.refresh_token === "string" && json.refresh_token.length > 0
        ? json.refresh_token
        : null,
    scope: typeof json.scope === "string" ? json.scope : null,
  };
}

interface DriveIdentity {
  account: string;
  email: string | null;
}

function readEmailAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim();
  if (email.length === 0 || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  return email;
}

async function authorizedIdentity(
  accessToken: string,
  deps: DriveAuthDeps,
): Promise<DriveIdentity> {
  const send = tokenHttp(deps, "google-drive/about");
  const { signal, cleanup } = linkSignal(30_000, deps.signal);
  let response: HttpResponseLike | null = null;
  try {
    response = await send(GOOGLE_DRIVE_ABOUT_URL, {
      method: "GET",
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "manual",
      signal,
      logLabel: "google-drive/about",
    });
  } catch {
    response = null;
  } finally {
    cleanup();
  }
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  if (response === null || !response.ok || response.status !== 200) {
    throw new GoogleDriveAuthError("identity_failed");
  }
  const json = await readJson(response);
  const user = json?.user;
  const record =
    typeof user === "object" && user !== null ? (user as Record<string, unknown>) : null;
  const permissionId = record?.permissionId;
  if (typeof permissionId !== "string" || permissionId.trim().length === 0) {
    throw new GoogleDriveAuthError("identity_failed");
  }
  return { account: permissionId, email: readEmailAddress(record?.emailAddress) };
}

function callbackError(status: string): GoogleDriveAuthError {
  if (status === "invalid_state") return new GoogleDriveAuthError("invalid_state");
  if (status === "denied") return new GoogleDriveAuthError("denied");
  if (status === "cancelled") return new GoogleDriveAuthError("cancelled");
  if (status === "timeout") return new GoogleDriveAuthError("timeout");
  return new GoogleDriveAuthError("exchange_failed");
}

/**
 * Starts a desktop OAuth authorization-code flow with S256 PKCE. The loopback listener is
 * opened before the fixed Google authorization origin. A callback with the wrong state, a
 * denial or a timeout never reaches the token endpoint.
 */
export async function connectDrive(
  deps: DriveAuthDeps = defaultDriveAuthDeps(),
): Promise<{ account: string; email: string | null }> {
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  const client = deps.client();
  if (client === null) throw new GoogleDriveAuthError("not_configured");
  if (!deps.secureAvailable()) throw new GoogleDriveAuthError("secure_store_unavailable");
  const state = randomPkceValue();
  const verifier = randomPkceValue();
  const challenge = drivePkceChallenge(verifier);
  let callback: { handle: number; redirectUri: string };
  try {
    callback = await deps.startCallback(state);
  } catch {
    throw new GoogleDriveAuthError("callback_unavailable");
  }
  if (deps.signal?.aborted) {
    await deps.cancelCallback(callback.handle).catch(() => {});
    throw new GoogleDriveAuthError("cancelled");
  }
  const authorize = new URL(GOOGLE_OAUTH_AUTHORIZE_URL);
  authorize.searchParams.set("client_id", client.clientId);
  authorize.searchParams.set("redirect_uri", callback.redirectUri);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", GOOGLE_DRIVE_SCOPE);
  authorize.searchParams.set("access_type", "offline");
  authorize.searchParams.set("prompt", "consent");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  try {
    await deps.openUrl(authorize.toString());
  } catch {
    await deps.cancelCallback(callback.handle);
    throw new GoogleDriveAuthError("callback_unavailable");
  }
  const onAbortCallback = () => {
    void deps.cancelCallback(callback.handle).catch(() => {});
  };
  deps.signal?.addEventListener("abort", onAbortCallback, { once: true });
  let outcome: { status: string; code?: string | null };
  try {
    outcome = await raceWithSignal(
      deps.waitCallback(callback.handle, CALLBACK_WAIT_MS),
      deps.signal,
    );
  } catch (caught) {
    await deps.cancelCallback(callback.handle).catch(() => {});
    if (caught instanceof GoogleDriveAuthError) throw caught;
    throw new GoogleDriveAuthError("callback_unavailable");
  } finally {
    deps.signal?.removeEventListener("abort", onAbortCallback);
  }
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  if (outcome.status !== "ok") throw callbackError(outcome.status);
  const code = outcome.code ?? null;
  if (code === null || code.length === 0) throw new GoogleDriveAuthError("exchange_failed");

  const tokenResponse = await sendForm(deps, "google-oauth/exchange", GOOGLE_OAUTH_TOKEN_URL, {
    code,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: callback.redirectUri,
    grant_type: "authorization_code",
    code_verifier: verifier,
  });
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  if (tokenResponse === null) {
    log.error("OAuth exchange failed: no response");
    throw new GoogleDriveAuthError("exchange_failed");
  }
  const tokenJson = await readJson(tokenResponse);
  if (!tokenResponse.ok) {
    // OAuth error fields can echo credentials. Only emit known codes and fixed labels.
    const error = tokenJson?.error;
    const code = typeof error === "string" && TOKEN_ERRORS.has(error) ? error : "unknown";
    const description = tokenJson?.error_description;
    const reason =
      description === "client_secret is missing." || description === "client_secret is missing"
        ? " missing_client_secret"
        : "";
    log.error(`OAuth exchange failed: HTTP ${tokenResponse.status} ${code}${reason}`);
    throw new GoogleDriveAuthError("exchange_failed");
  }
  const tokens = tokenJson === null ? null : readTokenJson(tokenJson);
  if (tokens === null) throw new GoogleDriveAuthError("exchange_failed");
  if (!includesDriveScope(tokens.scope)) throw new GoogleDriveAuthError("missing_scope");
  if (tokens.refreshToken === null) throw new GoogleDriveAuthError("missing_refresh_token");
  const identity = await authorizedIdentity(tokens.accessToken, deps);
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  if (activeAccount !== null && activeAccount !== identity.account) {
    throw new GoogleDriveAuthError("account_mismatch");
  }
  deps.secureSave(identity.account, tokens.refreshToken);
  activeAccount = identity.account;
  paused.delete(identity.account);
  sessions.set(identity.account, {
    account: identity.account,
    accessToken: tokens.accessToken,
    expiresAt: deps.now() + tokens.expiresIn * 1000,
    scope: GOOGLE_DRIVE_SCOPE,
  });
  return identity;
}

/** Reads the display email for an existing connection without changing its verified account key. */
export async function lookupDriveAccountEmail(
  account: string,
  deps: DriveAuthDeps = defaultDriveAuthDeps(),
): Promise<string | null> {
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  const session = await refreshDrive(account, deps);
  const identity = await authorizedIdentity(session.accessToken, deps);
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  if (identity.account !== account) throw new GoogleDriveAuthError("account_mismatch");
  return identity.email;
}

/**
 * Returns a usable access token for one account. Concurrent expired-token calls share one
 * refresh; invalid_grant pauses that account for explicit reconnect instead of retrying in a loop.
 */
export async function refreshDrive(
  account: string,
  deps: DriveAuthDeps = defaultDriveAuthDeps(),
): Promise<DriveSession> {
  if (deps.signal?.aborted) throw new GoogleDriveAuthError("cancelled");
  const existing = sessions.get(account);
  if (existing !== undefined && existing.expiresAt > deps.now() + 30_000) return existing;
  const pending = refreshing.get(account);
  if (pending !== undefined) return raceWithSignal(pending, deps.signal);
  if (paused.has(account)) throw new GoogleDriveAuthError("reconnect_required");
  const refreshToken = deps.secureGet(account);
  if (refreshToken === null) throw new GoogleDriveAuthError("reconnect_required");
  const client = deps.client();
  if (client === null) throw new GoogleDriveAuthError("not_configured");
  const epoch = epochs.get(account) ?? 0;
  const ownController = new AbortController();
  const onExternalAbort = () => ownController.abort(deps.signal?.reason);
  deps.signal?.addEventListener("abort", onExternalAbort, { once: true });
  refreshControllers.set(account, ownController);
  const promise = (async () => {
    const response = await sendForm(
      { ...deps, signal: ownController.signal },
      "google-oauth/refresh",
      GOOGLE_OAUTH_TOKEN_URL,
      {
        client_id: client.clientId,
        client_secret: client.clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      },
    );
    const json = await readJson(response);
    if (response !== null && json?.error === "invalid_grant") {
      paused.add(account);
      throw new GoogleDriveAuthError("invalid_grant");
    }
    if ((epochs.get(account) ?? 0) !== epoch) throw new GoogleDriveAuthError("disconnected");
    if (ownController.signal.aborted) throw new GoogleDriveAuthError("cancelled");
    if (response === null || !response.ok) throw new GoogleDriveAuthError("refresh_failed");
    const tokens = json === null ? null : readTokenJson(json);
    if (tokens === null) throw new GoogleDriveAuthError("refresh_failed");
    if (tokens.scope !== null && !includesDriveScope(tokens.scope)) {
      throw new GoogleDriveAuthError("missing_scope");
    }
    if ((epochs.get(account) ?? 0) !== epoch) throw new GoogleDriveAuthError("disconnected");
    if (tokens.refreshToken !== null) deps.secureSave(account, tokens.refreshToken);
    const session: DriveSession = {
      account,
      accessToken: tokens.accessToken,
      expiresAt: deps.now() + tokens.expiresIn * 1000,
      scope: tokens.scope ?? GOOGLE_DRIVE_SCOPE,
    };
    sessions.set(account, session);
    return session;
  })();
  refreshing.set(account, promise);
  try {
    return await raceWithSignal(promise, deps.signal);
  } finally {
    deps.signal?.removeEventListener("abort", onExternalAbort);
    if (refreshControllers.get(account) === ownController) refreshControllers.delete(account);
    if (refreshing.get(account) === promise) refreshing.delete(account);
  }
}

export interface DisconnectDriveOptions {
  /** Also call Google's revoke endpoint. This may affect other devices using the grant. */
  revoke?: boolean;
  deps?: DriveAuthDeps;
}

/**
 * Removes local authorization. Explicit revocation is a separate opt-in call. An in-flight
 * refresh is cancelled immediately and cannot re-adopt the account after this epoch bump.
 */
export async function disconnectDrive(
  account: string,
  options: DisconnectDriveOptions = {},
): Promise<void> {
  const deps = options.deps ?? defaultDriveAuthDeps();
  epochs.set(account, (epochs.get(account) ?? 0) + 1);
  refreshControllers.get(account)?.abort();
  refreshControllers.delete(account);
  sessions.delete(account);
  refreshing.delete(account);
  paused.delete(account);
  if (activeAccount === account) activeAccount = null;
  if (options.revoke === true) {
    const token = deps.secureGet(account);
    if (token !== null) {
      const response = await sendForm(deps, "google-oauth/revoke", GOOGLE_OAUTH_REVOKE_URL, {
        token,
      });
      deps.secureRemove(account);
      if (response === null || !response.ok) throw new GoogleDriveAuthError("revoke_failed");
      return;
    }
  }
  deps.secureRemove(account);
}

export function peekDriveSession(account: string): DriveSession | null {
  return sessions.get(account) ?? null;
}
