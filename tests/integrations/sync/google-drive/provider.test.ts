import { expect, test } from "nsh/test";
import type { HttpResponseLike, HttpRequestInit, FetchLike } from "../../../../src/services/http";
import { GoogleDriveAuthError } from "../../../../src/integrations/sync/google-drive/auth";
import { createGoogleDriveProvider } from "../../../../src/integrations/sync/google-drive/provider";

interface Call {
  url: string;
  init: HttpRequestInit;
}

function response(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResponseLike {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => text,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  };
}

function textResponse(
  status: number,
  text: string,
  headers: Record<string, string> = {},
): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text),
    text: async () => text,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  };
}

function listFile(id: string, version = "7", size = 123) {
  return { id, version, size, appProperties: { langnextProtocol: "config-v1" } };
}

function provider(fetchImpl: FetchLike) {
  return createGoogleDriveProvider({
    account: "permission-123",
    accessToken: async () => "token-a",
    fetchImpl,
  });
}

test("drive provider: lists every page, including a valid head after an empty first page", async () => {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const parsed = new URL(url);
    if (parsed.searchParams.get("pageToken") === "page-two") {
      return response(200, { files: [listFile("head-two", "9", 456)] });
    }
    return response(200, { files: [], nextPageToken: "page-two" });
  };
  const entries = await provider(fetchImpl).listFiles();
  expect(entries).toEqual([{ id: "head-two", version: "9", size: 456 }]);
  expect(calls).toHaveLength(2);
  const first = new URL(calls[0]!.url);
  expect(first.origin).toBe("https://www.googleapis.com");
  expect(first.pathname).toBe("/drive/v3/files");
  expect(first.searchParams.get("spaces")).toBe("appDataFolder");
  expect(first.searchParams.get("q")).toBe(
    "appProperties has { key='langnextProtocol' and value='config-v1' }",
  );
  expect(first.searchParams.get("fields")).toContain("appProperties");
  expect(calls[0]!.init.headers.authorization).toBe("Bearer token-a");
  expect(calls[0]!.init.redirect).toBe("manual");
  // The labeled HTTP wrapper consumes logLabel before invoking fetchImpl and suppresses bodies.
  expect(calls[0]!.init.logLabel).toBeUndefined();
  expect(new URL(calls[1]!.url).searchParams.get("pageToken")).toBe("page-two");
});

test("drive provider: rejects a metadata response without the protocol marker and repeated page tokens", async () => {
  const noMarker = async (): Promise<HttpResponseLike> =>
    response(200, { files: [{ id: "head", version: 1, size: 3, appProperties: {} }] });
  await expect(provider(noMarker).listFiles()).rejects.toMatchObject({ code: "invalid_metadata" });
  const looping: FetchLike = async () => response(200, { files: [], nextPageToken: "same" });
  await expect(provider(looping).listFiles()).rejects.toMatchObject({ code: "invalid_listing" });
});

test("drive provider: reserves one file ID and creates a marked multipart app-data file with that ID", async () => {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/files/generateIds")) return response(200, { ids: ["reserved-1"] });
    return response(200, { id: "reserved-1", version: "2" });
  };
  const sync = provider(fetchImpl);
  expect(await sync.reserveFileId()).toBe("reserved-1");
  const created = await sync.createFile("reserved-1", new TextEncoder().encode("sealed-head"));
  expect(created).toEqual({ status: "ok", fileId: "reserved-1", version: "2" });
  expect(calls).toHaveLength(2);
  const reserveUrl = new URL(calls[0]!.url);
  expect(reserveUrl.pathname).toBe("/drive/v3/files/generateIds");
  expect(reserveUrl.searchParams.get("space")).toBe("appDataFolder");
  const upload = calls[1]!;
  expect(upload.init.method).toBe("POST");
  expect(upload.url).toContain("upload/drive/v3/files");
  expect(upload.url).toContain("uploadType=multipart");
  expect(upload.init.redirect).toBe("manual");
  expect(upload.init.headers.authorization).toBe("Bearer token-a");
  const contentType = upload.init.headers["content-type"] ?? "";
  expect(contentType.startsWith("multipart/related; boundary=")).toBe(true);
  const body = upload.init.body as string;
  expect(body).toContain('"id":"reserved-1"');
  expect(body).toContain('"parents":["appDataFolder"]');
  expect(body).toContain('"langnextProtocol":"config-v1"');
  expect(body).toContain("sealed-head");
});

test("drive provider: an interrupted create is uncertain; discovery shows the single file without a second ID", async () => {
  const calls: Call[] = [];
  let created = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/files/generateIds")) return response(200, { ids: ["reserved-1"] });
    if (init.method === "POST") {
      created += 1;
      throw new Error("response was lost");
    }
    return response(200, { files: [listFile("reserved-1", "3", 11)] });
  };
  const sync = provider(fetchImpl);
  const id = await sync.reserveFileId();
  const uncertain = await sync.createFile(id, new TextEncoder().encode("sealed"));
  expect(uncertain).toEqual({ status: "uncertain", fileId: "reserved-1", reason: "network" });
  expect(created).toBe(1);
  const listed = await sync.listFiles();
  expect(listed.map((entry) => entry.id)).toEqual(["reserved-1"]);
  expect(created).toBe(1);
  expect(calls.filter((call) => call.url.includes("generateIds"))).toHaveLength(1);
});

test("drive provider: reads one bounded head and detects a changed version or expected-version mismatch", async () => {
  let phase = 0;
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("alt=media")) return textResponse(200, "sealed-head");
    phase += 1;
    return response(200, {
      id: "head-1",
      version: phase === 1 ? "10" : "10",
      size: 11,
      appProperties: { langnextProtocol: "config-v1" },
    });
  };
  const sync = provider(fetchImpl);
  const read = await sync.readFile("head-1", "10");
  expect(read.fileId).toBe("head-1");
  expect(read.version).toBe("10");
  expect(new TextDecoder().decode(read.bytes)).toBe("sealed-head");
  expect(calls.filter((call) => call.url.includes("alt=media"))).toHaveLength(1);

  await expect(sync.readFile("head-1", "9")).rejects.toMatchObject({ code: "version_changed" });

  let metadataCount = 0;
  const changed: FetchLike = async (url) => {
    if (url.includes("alt=media")) return textResponse(200, "sealed-head");
    metadataCount += 1;
    return response(200, {
      id: "head-1",
      version: metadataCount === 1 ? "10" : "11",
      size: 11,
      appProperties: { langnextProtocol: "config-v1" },
    });
  };
  await expect(provider(changed).readFile("head-1")).rejects.toMatchObject({
    code: "version_changed",
  });
});

test("drive provider: rejects redirects, wrong returned IDs and oversized responses", async () => {
  await expect(provider(async () => response(302, {})).listFiles()).rejects.toMatchObject({
    code: "redirected",
  });
  await expect(
    provider(async () => response(200, { files: [], nextPageToken: "next" })).listFiles(),
  ).rejects.toMatchObject({ code: "invalid_listing" });
  await expect(
    provider(async () => response(200, { id: "other", version: "1" })).createFile(
      "mine",
      new Uint8Array([1]),
    ),
  ).rejects.toMatchObject({ code: "wrong_id" });
  const huge = "x".repeat(1024 * 1024 + 2);
  await expect(provider(async () => textResponse(200, huge)).listFiles()).rejects.toMatchObject({
    code: "too_large",
  });
  await expect(
    provider(async () => response(409, {})).createFile("mine", new Uint8Array([1])),
  ).resolves.toEqual({ status: "uncertain", fileId: "mine", reason: "conflict" });
});

test("drive provider: updates only the owned file with media bytes and exposes conflict uncertainty", async () => {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return response(200, { id: "owned-1", version: "12" });
  };
  const sync = provider(fetchImpl);
  const result = await sync.updateFile("owned-1", new TextEncoder().encode("new-sealed-head"));
  expect(result).toEqual({ status: "ok", fileId: "owned-1", version: "12" });
  expect(calls[0]!.init.method).toBe("PATCH");
  expect(calls[0]!.url).toContain("/upload/drive/v3/files/owned-1?uploadType=media");
  expect(calls[0]!.init.body).toBe("new-sealed-head");
  expect(calls[0]!.init.headers.authorization).toBe("Bearer token-a");

  let conflictCalls = 0;
  const conflicting: FetchLike = async () => {
    conflictCalls += 1;
    return response(409, {});
  };
  const outcome = await provider(conflicting).updateFile("owned-1", new Uint8Array([1]));
  expect(outcome).toEqual({ status: "uncertain", fileId: "owned-1", reason: "conflict" });
  expect(conflictCalls).toBe(1);
  await expect(
    provider(conflicting).updateFile("../other", new Uint8Array([1])),
  ).rejects.toMatchObject({
    code: "invalid_file_id",
  });
});

test("drive provider: AbortSignal propagates into read/upload calls and aborted writes return uncertain so intents stay intact", async () => {
  const abortedReadController = new AbortController();
  let seenReadSignal: AbortSignal | undefined;
  const readProvider = createGoogleDriveProvider({
    account: "permission-abort",
    signal: abortedReadController.signal,
    accessToken: async () => "token-abort",
    fetchImpl: async (_url, init) => {
      seenReadSignal = init.signal;
      return await new Promise<HttpResponseLike>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  });
  const listPromise = readProvider.listFiles();
  await new Promise((resolve) => setTimeout(resolve, 5));
  abortedReadController.abort();
  await expect(listPromise).rejects.toMatchObject({ code: "http_error" });
  expect(seenReadSignal?.aborted).toBe(true);

  const uploadController = new AbortController();
  let seenUploadSignal: AbortSignal | undefined;
  const uploadProvider = createGoogleDriveProvider({
    account: "permission-abort",
    signal: uploadController.signal,
    accessToken: async () => "token-abort",
    fetchImpl: async (_url, init) => {
      seenUploadSignal = init.signal;
      return await new Promise<HttpResponseLike>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  });
  const updatePromise = uploadProvider.updateFile("owned-1", new Uint8Array([1, 2, 3]));
  await new Promise((resolve) => setTimeout(resolve, 5));
  uploadController.abort();
  await expect(updatePromise).resolves.toEqual({
    status: "uncertain",
    fileId: "owned-1",
    reason: "aborted",
  });
  expect(seenUploadSignal?.aborted).toBe(true);

  let calledWhenPreAborted = false;
  const preAborted = new AbortController();
  preAborted.abort();
  const preAbortedProvider = createGoogleDriveProvider({
    account: "permission-abort",
    signal: preAborted.signal,
    accessToken: async () => "token-abort",
    fetchImpl: async () => {
      calledWhenPreAborted = true;
      return response(200, {});
    },
  });
  await expect(preAbortedProvider.createFile("owned-1", new Uint8Array([1]))).resolves.toEqual({
    status: "uncertain",
    fileId: "owned-1",
    reason: "aborted",
  });
  expect(calledWhenPreAborted).toBe(false);
});

test("drive provider: propagates reconnect auth errors on reads while keeping writes uncertain", async () => {
  for (const code of ["reconnect_required", "invalid_grant"] as const) {
    const authProvider = createGoogleDriveProvider({
      account: "permission-auth",
      accessToken: async () => {
        throw new GoogleDriveAuthError(code);
      },
      fetchImpl: async () => response(200, {}),
    });
    await expect(authProvider.listFiles()).rejects.toMatchObject({
      name: "GoogleDriveAuthError",
      code,
    });
    await expect(authProvider.reserveFileId()).rejects.toMatchObject({
      name: "GoogleDriveAuthError",
      code,
    });
    await expect(authProvider.readFile("head-1")).rejects.toMatchObject({
      name: "GoogleDriveAuthError",
      code,
    });
    await expect(authProvider.updateFile("owned-1", new Uint8Array([1]))).resolves.toEqual({
      status: "uncertain",
      fileId: "owned-1",
      reason: "network",
    });
  }
});
