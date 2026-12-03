// ABOUTME: Runs the Windows WebView gate with a loopback listener.
// ABOUTME: Control requests prove that it processes HTTP before and during the test run.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  DICTIONARY_WEBVIEW_LOOPBACK as LOOPBACK,
  DICTIONARY_WEBVIEW_ORIGIN as ORIGIN,
} from "./dictionary-webview-loopback.ts";

const CONTROL_PATHS = [LOOPBACK.selfCheckPath, LOOPBACK.controlPath];
const PROBE_PATHS = [
  LOOPBACK.navigationPath,
  LOOPBACK.subresourcePath,
  LOOPBACK.resourceFramePath,
  LOOPBACK.resourceTopPath,
  LOOPBACK.resourceImagePath,
  LOOPBACK.resourceMediaPath,
];
const CONTROL_TIMEOUT_MS = 5_000;
const counts = new Map([...CONTROL_PATHS, ...PROBE_PATHS].map((path) => [path, 0]));

const server = createServer((request, response) => {
  const path = new URL(request.url ?? "/", ORIGIN).pathname;
  if (counts.has(path)) counts.set(path, counts.get(path) + 1);
  if (PROBE_PATHS.includes(path)) {
    console.error(
      `dictionary WebView gate: received ${request.method} ${path} (${request.headers["sec-fetch-dest"] ?? "unknown destination"})`,
    );
  }
  const isControl = CONTROL_PATHS.includes(path);
  response.writeHead(isControl ? 200 : 204, { "content-type": "text/plain" });
  response.end(isControl ? "listener-ok" : "");
});

async function checkListener(path) {
  const response = await fetch(`${ORIGIN}${path}`, {
    signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
  });
  const result = await response.text();
  if (!response.ok || result !== "listener-ok" || counts.get(path) !== 1) {
    throw new Error(`listener check failed: ${path}`);
  }
}

function fail(message) {
  console.error(`dictionary WebView gate: ${message}`);
  process.exitCode = 1;
}

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(LOOPBACK.port, LOOPBACK.host, resolve);
  });
} catch (error) {
  console.error(
    `dictionary WebView gate: could not listen on ${LOOPBACK.host}:${LOOPBACK.port}: ${error.message}`,
  );
  process.exit(1);
}

try {
  await checkListener(LOOPBACK.selfCheckPath);

  const run = spawn(
    process.platform === "win32" ? "nsh.exe" : "nsh",
    [
      "test",
      ".mise/tests/dictionary-webview.test.ts",
      "--target",
      "windows",
      ...process.argv.slice(2),
    ],
    { stdio: "inherit" },
  );
  const duringTest = once(run, "spawn").then(async () => {
    await checkListener(LOOPBACK.controlPath);
    if (run.exitCode !== null || run.signalCode !== null) {
      throw new Error("the listener control did not complete while nsh test was running");
    }
  });
  const [test, control] = await Promise.allSettled([once(run, "exit"), duringTest]);
  if (test.status === "rejected") throw test.reason;
  const [status, signal] = test.value;
  if (status !== 0) fail(`nsh test exited with ${status ?? signal}`);
  if (control.status === "rejected") throw control.reason;
  console.log("dictionary WebView gate: listener controls passed before and during nsh test");
} catch (error) {
  fail(error.message);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

const probes = PROBE_PATHS.map((path) => `${path}=${counts.get(path)}`).join(", ");
console.log(`dictionary WebView gate: ${probes}`);
for (const path of PROBE_PATHS) {
  if (counts.get(path) !== 0) {
    fail(`a blocked probe reached the listener: ${path} (${counts.get(path)})`);
  }
}
