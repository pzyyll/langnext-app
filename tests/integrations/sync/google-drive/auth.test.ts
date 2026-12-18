import { expect, test } from "nsh/test";
import {
  connectDrive,
  defaultDriveAuthDeps,
  disconnectDrive,
  drivePkceChallenge,
  GOOGLE_DRIVE_ABOUT_URL,
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_OAUTH_AUTHORIZE_URL,
  GOOGLE_OAUTH_TOKEN_URL,
  lookupDriveAccountEmail,
  peekDriveSession,
  refreshDrive,
  type DriveAuthDeps,
} from "../../../../src/integrations/sync/google-drive/auth";
import type { FetchLike, HttpRequestInit, HttpResponseLike } from "../../../../src/services/http";

function response(status: number, body: unknown): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => null },
  };
}

interface Call {
  url: string;
  init: HttpRequestInit;
}

function baseDeps(overrides: Partial<DriveAuthDeps> = {}): DriveAuthDeps {
  const saved = new Map<string, string>();
  return {
    ...defaultDriveAuthDeps(),
    client: () => ({ clientId: "desktop-client-test", clientSecret: "desktop-secret-test" }),
    secureAvailable: () => true,
    startCallback: async () => ({ handle: 1, redirectUri: "http://127.0.0.1:5555/callback" }),
    waitCallback: async () => ({ status: "ok", code: "auth-code" }),
    cancelCallback: async () => true,
    openUrl: async () => {},
    secureGet: (account) => saved.get(account) ?? null,
    secureSave: (account, token) => {
      saved.set(account, token);
    },
    secureRemove: (account) => {
      saved.delete(account);
    },
    now: () => 1000,
    ...overrides,
  };
}

function collectCalls(calls: Call[]): FetchLike {
  return async (url: string, init: HttpRequestInit) => {
    calls.push({ url, init });
    throw new Error("unexpected fetch");
  };
}

test("google auth: connects with PKCE, verifies permission id and persists the refresh token", async () => {
  const calls: Call[] = [];
  let opened = "";
  let issuedState = "";
  const saved: Array<[string, string]> = [];
  const deps = baseDeps({
    startCallback: async (state) => {
      issuedState = state;
      return { handle: 7, redirectUri: "http://127.0.0.1:5555/callback" };
    },
    openUrl: async (url) => {
      opened = url;
    },
    secureSave: (account, token) => {
      saved.push([account, token]);
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url === GOOGLE_OAUTH_TOKEN_URL) {
        return response(200, {
          access_token: "access-1",
          expires_in: 3600,
          refresh_token: "refresh-1",
          scope: GOOGLE_DRIVE_SCOPE,
        });
      }
      if (url === GOOGLE_DRIVE_ABOUT_URL) {
        return response(200, {
          user: { permissionId: "permission-123", emailAddress: "user@example.com" },
        });
      }
      throw new Error("unexpected");
    },
  });
  try {
    const result = await connectDrive(deps);
    expect(result).toEqual({ account: "permission-123", email: "user@example.com" });
    const url = new URL(opened);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.pathname).toBe("/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("desktop-client-test");
    expect(url.href).not.toContain("desktop-secret-test");
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:5555/callback");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe(GOOGLE_DRIVE_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe(issuedState);
    expect(url.href.startsWith(GOOGLE_OAUTH_AUTHORIZE_URL)).toBe(true);

    expect(calls).toHaveLength(2);
    const token = calls[0]!;
    expect(token.url).toBe(GOOGLE_OAUTH_TOKEN_URL);
    expect(token.init.redirect).toBe("manual");
    const form = new URLSearchParams(token.init.body as string);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("auth-code");
    expect(form.get("redirect_uri")).toBe("http://127.0.0.1:5555/callback");
    expect(form.get("client_id")).toBe("desktop-client-test");
    expect(form.get("client_secret")).toBe("desktop-secret-test");
    const verifier = form.get("code_verifier") ?? "";
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(drivePkceChallenge(verifier)).toBe(url.searchParams.get("code_challenge"));
    expect(token.init.headers.authorization).toBeUndefined();
    expect(calls[1]!.url).toBe(GOOGLE_DRIVE_ABOUT_URL);
    expect(calls[1]!.url).toContain("emailAddress");
    expect(calls[1]!.init.headers.authorization).toBe("Bearer access-1");
    expect(saved).toEqual([["permission-123", "refresh-1"]]);
  } finally {
    await disconnectDrive("permission-123", { deps });
  }
});

test("google auth: exchange failures log only recognized OAuth diagnostics", async () => {
  const original = console.error;
  const logs: string[] = [];
  console.error = (...args: unknown[]) => {
    logs.push(JSON.stringify(args));
  };
  try {
    for (const [error, description, expected] of [
      ["invalid_request", "client_secret is missing.", "invalid_request missing_client_secret"],
      ["invalid_grant", "rejected private-marker", "invalid_grant"],
      ["private-marker", "private-marker", "unknown"],
    ] as const) {
      logs.length = 0;
      const deps = baseDeps({
        fetchImpl: async () =>
          response(400, { error, error_description: description, access_token: "private-marker" }),
      });
      await expect(connectDrive(deps)).rejects.toMatchObject({ code: "exchange_failed" });
      const output = logs.join("\n");
      expect(output).toContain(`OAuth exchange failed: HTTP 400 ${expected}`);
      expect(output).not.toContain("private-marker");
      expect(output).not.toContain("auth-code");
      expect(output).not.toContain("desktop-client-test");
      expect(output).not.toContain("desktop-secret-test");
    }
  } finally {
    console.error = original;
  }
});

test("google auth: invalid state, denial, cancellation and timeout never exchange the code", async () => {
  for (const status of ["invalid_state", "denied", "cancelled", "timeout"]) {
    const calls: Call[] = [];
    const deps = baseDeps({
      waitCallback: async () => ({ status, code: "must-not-be-used" }),
      fetchImpl: collectCalls(calls),
    });
    let error: unknown;
    try {
      await connectDrive(deps);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: status });
    expect(calls).toHaveLength(0);
  }
  const notConfigured = baseDeps({ client: () => null });
  await expect(connectDrive(notConfigured)).rejects.toMatchObject({ code: "not_configured" });
});

test("google auth: simultaneous expired requests share one refresh and invalid_grant pauses", async () => {
  let now = 1000;
  let tokenCalls = 0;
  let aboutCalls = 0;
  let refreshForm: URLSearchParams | undefined;
  const sessions: DriveAuthDeps = baseDeps({
    now: () => now,
    fetchImpl: async (url, init) => {
      if (url === GOOGLE_DRIVE_ABOUT_URL) {
        aboutCalls += 1;
        return response(200, { user: { permissionId: "permission-123" } });
      }
      tokenCalls += 1;
      if (tokenCalls === 2) refreshForm = new URLSearchParams(init.body as string);
      return response(200, {
        access_token: `access-${tokenCalls}`,
        expires_in: 3600,
        refresh_token: tokenCalls === 1 ? "refresh-1" : undefined,
        scope: GOOGLE_DRIVE_SCOPE,
      });
    },
  });
  try {
    await connectDrive(sessions);
    expect(tokenCalls).toBe(1);
    expect(aboutCalls).toBe(1);
    now += 3600 * 1000 + 1;
    const [one, two, three] = await Promise.all([
      refreshDrive("permission-123", sessions),
      refreshDrive("permission-123", sessions),
      refreshDrive("permission-123", sessions),
    ]);
    expect(tokenCalls).toBe(2);
    expect(refreshForm?.get("client_secret")).toBe("desktop-secret-test");
    expect(one.accessToken).toBe("access-2");
    expect(two.accessToken).toBe("access-2");
    expect(three.accessToken).toBe("access-2");
    expect(peekDriveSession("permission-123")?.accessToken).toBe("access-2");

    now += 3600 * 1000 + 1;
    let invalidCalls = 0;
    const invalid: DriveAuthDeps = {
      ...sessions,
      now: () => now,
      fetchImpl: async () => {
        invalidCalls += 1;
        return response(400, { error: "invalid_grant", error_description: "expired" });
      },
    };
    await expect(refreshDrive("permission-123", invalid)).rejects.toMatchObject({
      code: "invalid_grant",
    });
    await expect(refreshDrive("permission-123", invalid)).rejects.toMatchObject({
      code: "reconnect_required",
    });
    expect(invalidCalls).toBe(1);
  } finally {
    await disconnectDrive("permission-123", { deps: sessions });
  }
});

test("google auth: looks up the display email for an existing connection without changing the account key", async () => {
  const identityServer = (account: string, email: string | null) =>
    baseDeps({
      secureGet: () => "refresh-1",
      fetchImpl: async (url) => {
        if (url === GOOGLE_OAUTH_TOKEN_URL) {
          return response(200, {
            access_token: "access-lookup",
            expires_in: 3600,
            scope: GOOGLE_DRIVE_SCOPE,
          });
        }
        if (url === GOOGLE_DRIVE_ABOUT_URL) {
          return response(200, {
            user: {
              permissionId: account,
              ...(email === null ? {} : { emailAddress: email }),
            },
          });
        }
        throw new Error("unexpected");
      },
    });

  const found = identityServer("permission-email", "person@example.com");
  const missing = identityServer("permission-no-email", null);
  const mismatch = identityServer("permission-other", "other@example.com");
  try {
    expect(await lookupDriveAccountEmail("permission-email", found)).toBe("person@example.com");
    expect(await lookupDriveAccountEmail("permission-no-email", missing)).toBeNull();
    await expect(lookupDriveAccountEmail("permission-mismatch", mismatch)).rejects.toMatchObject({
      code: "account_mismatch",
    });
  } finally {
    await disconnectDrive("permission-email", { deps: found });
    await disconnectDrive("permission-no-email", { deps: missing });
    await disconnectDrive("permission-mismatch", { deps: mismatch });
  }
});

test("google auth: account mismatch is rejected before touching the previous account token", async () => {
  let aboutAccount = "permission-first";
  const saved = new Map<string, string>();
  const deps = baseDeps({
    secureGet: (account) => saved.get(account) ?? null,
    secureSave: (account, token) => {
      saved.set(account, token);
    },
    secureRemove: (account) => {
      saved.delete(account);
    },
    fetchImpl: async (url) => {
      if (url === GOOGLE_DRIVE_ABOUT_URL)
        return response(200, {
          user: { permissionId: aboutAccount, emailAddress: `${aboutAccount}@example.com` },
        });
      return response(200, {
        access_token: "a",
        expires_in: 3600,
        refresh_token: "r",
        scope: GOOGLE_DRIVE_SCOPE,
      });
    },
  });
  try {
    expect(await connectDrive(deps)).toEqual({
      account: "permission-first",
      email: "permission-first@example.com",
    });
    aboutAccount = "permission-second";
    await expect(connectDrive(deps)).rejects.toMatchObject({ code: "account_mismatch" });
    expect([...saved.entries()]).toEqual([["permission-first", "r"]]);
  } finally {
    await disconnectDrive("permission-first", { deps });
  }
});

test("google auth: disconnect invalidates a late refresh and revoke is a separate opt-in", async () => {
  let now = 1000;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Call[] = [];
  const deps = baseDeps({
    now: () => now,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url === GOOGLE_DRIVE_ABOUT_URL)
        return response(200, { user: { permissionId: "permission-123" } });
      if (url === GOOGLE_OAUTH_TOKEN_URL) {
        const form = new URLSearchParams(init.body as string);
        if (form.get("grant_type") === "refresh_token") {
          await gate;
          return response(200, {
            access_token: "late",
            expires_in: 3600,
            scope: GOOGLE_DRIVE_SCOPE,
          });
        }
        return response(200, {
          access_token: "first",
          expires_in: 3600,
          refresh_token: "refresh-1",
          scope: GOOGLE_DRIVE_SCOPE,
        });
      }
      return response(200, {});
    },
  });
  await connectDrive(deps);
  now += 3600 * 1000 + 1;
  const refreshing = refreshDrive("permission-123", deps);
  await disconnectDrive("permission-123", { deps });
  release();
  await expect(refreshing).rejects.toMatchObject({ code: "disconnected" });
  expect(peekDriveSession("permission-123")).toBeNull();

  await connectDrive(deps);
  const before = calls.length;
  await disconnectDrive("permission-123", { deps, revoke: true });
  expect(calls.slice(before).map((call) => call.url)).toContain(
    "https://oauth2.googleapis.com/revoke",
  );
  expect(depeek(deps)).toBeNull();
});

function depeek(deps: DriveAuthDeps): string | null {
  return deps.secureGet("permission-123");
}

test("google auth: AbortSignal cancels in-flight connectDrive and refreshDrive cleanly", async () => {
  const connectController = new AbortController();
  let cancelledHandle: number | null = null;
  let tokenCalled = false;
  const connectDeps = baseDeps({
    signal: connectController.signal,
    waitCallback: async () => {
      connectController.abort();
      return { status: "ok", code: "late-code" };
    },
    cancelCallback: async (handle) => {
      cancelledHandle = handle;
      return true;
    },
    fetchImpl: async () => {
      tokenCalled = true;
      return response(200, {});
    },
  });
  await expect(connectDrive(connectDeps)).rejects.toMatchObject({ code: "cancelled" });
  expect(cancelledHandle).toBe(1);
  expect(tokenCalled).toBe(false);

  let now = 1000;
  let observedSignal: AbortSignal | undefined;
  const setupDeps = baseDeps({
    now: () => now,
    fetchImpl: async (url, init) => {
      if (url === GOOGLE_DRIVE_ABOUT_URL) {
        return response(200, { user: { permissionId: "permission-abort" } });
      }
      const form = new URLSearchParams(init.body as string);
      if (form.get("grant_type") === "authorization_code") {
        return response(200, {
          access_token: "at-init",
          expires_in: 3600,
          refresh_token: "rt-init",
          scope: GOOGLE_DRIVE_SCOPE,
        });
      }
      observedSignal = init.signal;
      return await new Promise<HttpResponseLike>((_resolve, reject) => {
        init.signal.addEventListener(
          "abort",
          () => {
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    },
  });
  await connectDrive(setupDeps);
  now += 3600 * 1000 + 1;
  const refreshController = new AbortController();
  const refreshPromise = refreshDrive("permission-abort", {
    ...setupDeps,
    signal: refreshController.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  refreshController.abort();
  await expect(refreshPromise).rejects.toMatchObject({ code: "cancelled" });
  expect(observedSignal?.aborted).toBe(true);
  await disconnectDrive("permission-abort", { deps: setupDeps });
});
