import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DEV_APP_ID = "com.langnext.dev";
export const DEV_APP_NAME = "Langnext Dev";
export const DEV_RELATIVE_DIR = ".nsh/dev";

const LINKED_DIRS = ["node_modules", "target"];
const MIRRORED_DIRS = ["src", "assets", "locales"];
const SYNCED_FILES = ["App.tsx", "theme.json", "package.json"];
const STALE_LINKS = ["ext"];

function writeIfChanged(filePath, content) {
  try {
    if (fs.readFileSync(filePath, "utf8") === content) return;
  } catch {
    // Missing or unreadable target; write it below.
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function removeLink(linkPath) {
  try {
    fs.unlinkSync(linkPath);
  } catch {
    fs.rmdirSync(linkPath);
  }
}

function sameTargetPath(left, right) {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function ensureDirLink(targetDir, linkPath) {
  fs.mkdirSync(targetDir, { recursive: true });
  let stat = null;
  try {
    stat = fs.lstatSync(linkPath);
  } catch {
    stat = null;
  }
  if (stat !== null) {
    if (!stat.isSymbolicLink()) {
      throw new Error(`Expected ${linkPath} to be a symlink or junction.`);
    }
    const existing = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
    if (sameTargetPath(existing, targetDir)) return;
    removeLink(linkPath);
  }
  fs.symlinkSync(targetDir, linkPath, process.platform === "win32" ? "junction" : "dir");
}

function removeStaleLink(linkPath) {
  let stat = null;
  try {
    stat = fs.lstatSync(linkPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) {
    removeLink(linkPath);
  }
}

function copyFileIfChanged(sourcePath, destinationPath) {
  const sourceBytes = fs.readFileSync(sourcePath);
  try {
    const existingStat = fs.lstatSync(destinationPath);
    if (existingStat.isFile()) {
      const existingBytes = fs.readFileSync(destinationPath);
      if (sourceBytes.equals(existingBytes)) return;
    } else if (existingStat.isSymbolicLink()) {
      removeLink(destinationPath);
    } else {
      fs.rmSync(destinationPath, { recursive: true, force: true });
    }
  } catch {
    // Missing destination; copy below.
  }
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.writeFileSync(destinationPath, sourceBytes);
}

/**
 * Mirrors source files as real files inside `.nsh/dev`. NSH rejects imported assets whose
 * canonical path resolves outside the app directory, so `src/`, `assets/` and `locales/`
 * cannot be junctions back to the repository root.
 */
function syncMirroredDir(sourceDir, destinationDir) {
  let destStat = null;
  try {
    destStat = fs.lstatSync(destinationDir);
  } catch {
    destStat = null;
  }
  if (destStat !== null && destStat.isSymbolicLink()) {
    removeLink(destinationDir);
    destStat = null;
  } else if (destStat !== null && !destStat.isDirectory()) {
    fs.rmSync(destinationDir, { force: true });
    destStat = null;
  }
  if (destStat === null) {
    fs.mkdirSync(destinationDir, { recursive: true });
  }

  const expected = new Set();
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    expected.add(entry.name);
    const srcPath = path.join(sourceDir, entry.name);
    const dstPath = path.join(destinationDir, entry.name);
    if (entry.isDirectory()) {
      syncMirroredDir(srcPath, dstPath);
    } else if (entry.isFile()) {
      copyFileIfChanged(srcPath, dstPath);
    }
  }

  for (const entry of fs.readdirSync(destinationDir, { withFileTypes: true })) {
    if (expected.has(entry.name)) continue;
    const stalePath = path.join(destinationDir, entry.name);
    const staleStat = fs.lstatSync(stalePath);
    if (staleStat.isSymbolicLink()) {
      removeLink(stalePath);
    } else {
      fs.rmSync(stalePath, { recursive: true, force: true });
    }
  }
}

function syncMirroredEntry(sourceRoot, destinationRoot, relativePath) {
  const sourcePath = path.join(sourceRoot, relativePath);
  const destinationPath = path.join(destinationRoot, relativePath);
  let sourceStat = null;
  try {
    sourceStat = fs.lstatSync(sourcePath);
  } catch {
    sourceStat = null;
  }
  if (sourceStat === null) {
    let destStat = null;
    try {
      destStat = fs.lstatSync(destinationPath);
    } catch {
      return;
    }
    if (destStat.isSymbolicLink()) {
      removeLink(destinationPath);
    } else {
      fs.rmSync(destinationPath, { recursive: true, force: true });
    }
    return;
  }
  if (sourceStat.isDirectory()) {
    syncMirroredDir(sourcePath, destinationPath);
  } else if (sourceStat.isFile()) {
    copyFileIfChanged(sourcePath, destinationPath);
  }
}

/** Builds the isolated dev manifest while keeping release nsh.json unchanged. */
export function buildDevManifest(manifest, rootDir, devDir) {
  const next = structuredClone(manifest);
  next.id = DEV_APP_ID;
  next.name = DEV_APP_NAME;
  if (next.window && typeof next.window === "object") {
    next.window = { ...next.window, title: DEV_APP_NAME };
  }
  delete next.updater;
  if (next.dependencies && typeof next.dependencies === "object") {
    next.dependencies = Object.fromEntries(
      Object.entries(next.dependencies).map(([key, value]) => {
        if (value && typeof value === "object" && typeof value.path === "string") {
          const relative = path
            .relative(devDir, path.resolve(rootDir, value.path))
            .replaceAll("\\", "/");
          return [key, { ...value, path: relative }];
        }
        return [key, value];
      }),
    );
  }
  return next;
}

function writeDevManifest(resolvedRoot, devDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(resolvedRoot, "nsh.json"), "utf8"));
  const devManifest = buildDevManifest(manifest, resolvedRoot, devDir);
  writeIfChanged(path.join(devDir, "nsh.json"), `${JSON.stringify(devManifest, null, 2)}\n`);
}

/** Creates or refreshes `.nsh/dev` so `mise run dev` uses `com.langnext.dev`. */
export function prepareDevApp(rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir);
  const devDir = path.join(resolvedRoot, DEV_RELATIVE_DIR);
  fs.mkdirSync(devDir, { recursive: true });

  writeDevManifest(resolvedRoot, devDir);
  writeIfChanged(
    path.join(devDir, "tsconfig.json"),
    `${JSON.stringify(
      {
        extends: "./.nsh/tsconfig.json",
        include: ["**/*.ts", "**/*.tsx"],
        exclude: ["node_modules", "target"],
      },
      null,
      2,
    )}\n`,
  );

  for (const name of STALE_LINKS) {
    removeStaleLink(path.join(devDir, name));
  }
  for (const name of LINKED_DIRS) {
    const targetDir = path.join(resolvedRoot, name);
    if (name === "node_modules" && !fs.existsSync(targetDir)) continue;
    ensureDirLink(targetDir, path.join(devDir, name));
  }
  for (const name of MIRRORED_DIRS) {
    const sourceDir = path.join(resolvedRoot, name);
    if (!fs.existsSync(sourceDir)) continue;
    syncMirroredDir(sourceDir, path.join(devDir, name));
  }
  for (const name of SYNCED_FILES) {
    const sourcePath = path.join(resolvedRoot, name);
    if (!fs.existsSync(sourcePath)) continue;
    copyFileIfChanged(sourcePath, path.join(devDir, name));
  }

  return DEV_RELATIVE_DIR;
}

function startDevWatchers(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const devDir = path.join(resolvedRoot, DEV_RELATIVE_DIR);
  const watchers = [];
  const pendingTimers = new Map();

  const scheduleSync = (key, run) => {
    const existing = pendingTimers.get(key);
    if (existing !== undefined) clearTimeout(existing);
    const timer = setTimeout(() => {
      pendingTimers.delete(key);
      try {
        run();
      } catch {
        // Ignore transient mid-save errors while editors replace files atomically.
      }
    }, 60);
    pendingTimers.set(key, timer);
  };

  for (const dirName of MIRRORED_DIRS) {
    const sourceDir = path.join(resolvedRoot, dirName);
    if (!fs.existsSync(sourceDir)) continue;
    const destDir = path.join(devDir, dirName);
    watchers.push(
      fs.watch(sourceDir, { recursive: true }, (_eventType, filename) => {
        if (!filename) {
          scheduleSync(`dir:${dirName}`, () => syncMirroredDir(sourceDir, destDir));
          return;
        }
        const rel = filename.toString();
        scheduleSync(`${dirName}:${rel}`, () => syncMirroredEntry(sourceDir, destDir, rel));
      }),
    );
  }

  const rootFiles = new Set([...SYNCED_FILES, "nsh.json"]);
  watchers.push(
    fs.watch(resolvedRoot, (_eventType, filename) => {
      if (!filename) return;
      const name = filename.toString();
      if (!rootFiles.has(name)) return;
      if (name === "nsh.json") {
        scheduleSync("file:nsh.json", () => writeDevManifest(resolvedRoot, devDir));
        return;
      }
      scheduleSync(`file:${name}`, () => {
        const sourcePath = path.join(resolvedRoot, name);
        if (fs.existsSync(sourcePath)) {
          copyFileIfChanged(sourcePath, path.join(devDir, name));
        }
      });
    }),
  );

  return () => {
    for (const timer of pendingTimers.values()) clearTimeout(timer);
    pendingTimers.clear();
    for (const watcher of watchers) watcher.close();
  };
}

function runDevApp(args) {
  const devDir = prepareDevApp();
  const stopWatchers = startDevWatchers(process.cwd());
  const child = spawn("nsh", ["run", devDir, ...args], { stdio: "inherit" });
  const forwardSignal = (signal) => {
    if (!child.killed) child.kill(signal);
  };
  process.on("SIGINT", forwardSignal);
  process.on("SIGTERM", forwardSignal);
  child.on("error", (error) => {
    stopWatchers();
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    process.off("SIGINT", forwardSignal);
    process.off("SIGTERM", forwardSignal);
    stopWatchers();
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const args = process.argv.slice(2);
  if (args[0] === "--run") {
    runDevApp(args.slice(1));
  } else {
    process.stdout.write(`${prepareDevApp()}\n`);
  }
}
