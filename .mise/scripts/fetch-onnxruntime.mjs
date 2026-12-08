import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import https from "node:https";

// The x86_64 macOS ONNX Runtime that `ort` cannot download for us: Homebrew ships no
// bottle for it and Microsoft builds macOS only for arm64 from 1.24 on. `ort` needs API
// 24, so 1.32.0 is the version this repository builds once and publishes.
export const ONNXRUNTIME_VERSION = "1.32.0";
export const ONNXRUNTIME_BYTES = 25_540_480;
export const ONNXRUNTIME_SHA256 =
  "d8d38c8a1737c332fac24171a5efcc58b101d5e00049bcbc1624244906d97e35";

export function releaseTag(version = ONNXRUNTIME_VERSION) {
  return `onnxruntime-x86_64-${version}`;
}

export function releaseUrl(version = ONNXRUNTIME_VERSION) {
  return `https://github.com/pzyyll/langnext-app/releases/download/${releaseTag(version)}/libonnxruntime.dylib`;
}

/** Where the verified copy is kept: inside the ignored `.nsh/`, so it survives between runs. */
export function cachePath(root, version = ONNXRUNTIME_VERSION) {
  return path.join(root, ".nsh", "cache", "onnxruntime", version, "libonnxruntime.dylib");
}

export function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * The reason `filePath` is not the pinned library, or `null` when it is.
 *
 * Both the size and the digest are checked: the size catches a truncated download before
 * hashing 25 MB, and the digest is what actually pins the bytes.
 */
export function verifyFile(filePath, expected = ONNXRUNTIME_SHA256) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return `missing at ${filePath}`;
  }
  if (!stat.isFile()) return `not a file at ${filePath}`;
  if (stat.size !== ONNXRUNTIME_BYTES) {
    return `${filePath} is ${stat.size} bytes, expected ${ONNXRUNTIME_BYTES}`;
  }
  const actual = sha256File(filePath);
  if (actual !== expected) {
    return `${filePath} has sha256 ${actual}, expected ${expected}`;
  }
  return null;
}

function download(url, destination, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (response) => {
        const { statusCode = 0, headers } = response;
        if (statusCode >= 300 && statusCode < 400 && headers.location) {
          response.resume();
          if (redirects === 0) {
            reject(new Error(`Too many redirects for ${url}.`));
            return;
          }
          const next = new URL(headers.location, url).toString();
          download(next, destination, redirects - 1).then(resolve, reject);
          return;
        }
        if (statusCode !== 200) {
          response.resume();
          reject(new Error(`GET ${url} answered ${statusCode}.`));
          return;
        }
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        const partial = `${destination}.part`;
        const file = fs.createWriteStream(partial);
        response.pipe(file);
        file.on("finish", () => {
          file.close(() => {
            fs.renameSync(partial, destination);
            resolve();
          });
        });
        file.on("error", reject);
      })
      .on("error", reject);
  });
}

/**
 * The pinned library, downloading it once when the cache is empty or stale.
 *
 * A local copy that already matches is reused, so this costs one hash per run.
 */
export async function ensureDylib({
  root,
  url = releaseUrl(),
  expected = ONNXRUNTIME_SHA256,
  log = () => {},
} = {}) {
  const cached = root ? cachePath(root) : null;
  if (cached) {
    const problem = verifyFile(cached, expected);
    if (problem === null) return cached;
    if (!problem.startsWith("missing at ")) {
      log(`Discarding ${cached}: ${problem}`);
      fs.rmSync(cached, { force: true });
    }
  }
  const target = cached ?? cachePath(process.cwd());
  log(`Downloading ONNX Runtime ${ONNXRUNTIME_VERSION} from ${url}`);
  await download(url, target);
  const problem = verifyFile(target, expected);
  if (problem !== null) {
    fs.rmSync(target, { force: true });
    throw new Error(`The downloaded library failed verification: ${problem}`);
  }
  return target;
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

async function main(args) {
  const root = path.resolve(argValue(args, "--root") ?? ".");
  const expected = argValue(args, "--sha256") ?? ONNXRUNTIME_SHA256;
  const url = argValue(args, "--url") ?? releaseUrl();

  if (args.includes("--verify")) {
    const file = argValue(args, "--verify");
    const problem = verifyFile(file, expected);
    if (problem !== null) throw new Error(problem);
    process.stdout.write(`${sha256File(file)}\n`);
    return;
  }

  if (args.includes("--publish-hint")) {
    process.stdout.write(
      [
        `tag: ${releaseTag()}`,
        `file: ${path.join("/usr/local/opt/onnxruntime/lib", "libonnxruntime.dylib")}`,
        `sha256: ${ONNXRUNTIME_SHA256}`,
        `bytes: ${ONNXRUNTIME_BYTES}`,
        `url: ${url}`,
      ].join("\n") + "\n",
    );
    return;
  }

  const file = await ensureDylib({
    root,
    url,
    expected,
    log: (message) => process.stderr.write(`${message}\n`),
  });
  process.stdout.write(`${file}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
