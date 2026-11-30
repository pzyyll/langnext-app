// ABOUTME: Runs the Windows WebView gate with a loopback listener.
// ABOUTME: The listener self-check proves it is up before zero probe hits are trusted.
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { DICTIONARY_WEBVIEW_LOOPBACK as LOOPBACK } from "./dictionary-webview-loopback.ts";

const PROBE_PATHS = [LOOPBACK.navigationPath, LOOPBACK.subresourcePath];
const counts = new Map([[LOOPBACK.selfCheckPath, 0], ...PROBE_PATHS.map((path) => [path, 0])]);

const server = createServer((request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (counts.has(path)) counts.set(path, counts.get(path) + 1);
  response.writeHead(path === LOOPBACK.selfCheckPath ? 200 : 204, {
    "content-type": "text/plain",
  });
  response.end(path === LOOPBACK.selfCheckPath ? "listener-ok" : "");
});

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
  const selfCheck = await fetch(
    `http://${LOOPBACK.host}:${LOOPBACK.port}${LOOPBACK.selfCheckPath}`,
  );
  const selfCheckText = await selfCheck.text();
  if (
    !selfCheck.ok ||
    selfCheckText !== "listener-ok" ||
    counts.get(LOOPBACK.selfCheckPath) !== 1
  ) {
    fail("the listener self-check failed; probe counts would be meaningless");
  }

  const run = spawnSync(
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
  if (run.error) {
    fail(`could not run nsh test: ${run.error.message}`);
  } else if (run.status !== 0) {
    fail(`nsh test exited with ${run.status}`);
  }

  const probes = PROBE_PATHS.map((path) => `${path}=${counts.get(path)}`).join(", ");
  console.log(`dictionary WebView gate: listener self-check ok; ${probes}`);
  for (const path of PROBE_PATHS) {
    if (counts.get(path) !== 0) {
      fail(`a blocked probe reached the listener: ${path} (${counts.get(path)})`);
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
