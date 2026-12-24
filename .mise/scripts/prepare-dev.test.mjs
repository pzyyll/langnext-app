import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEV_APP_ID,
  DEV_APP_NAME,
  DEV_RELATIVE_DIR,
  buildDevManifest,
  prepareDevApp,
} from "./prepare-dev.mjs";

test("buildDevManifest isolates id, name and title, strips updater, and relativizes path deps", () => {
  const rootDir = path.resolve("repo-root");
  const devDir = path.join(rootDir, DEV_RELATIVE_DIR);
  const manifest = {
    id: "com.langnext",
    name: "Langnext",
    version: "0.6.0",
    updater: { github: "owner/repo", publicKey: "abc" },
    dependencies: {
      "langnext-native": { path: "ext/langnext-native" },
      other: { version: "1.0.0" },
    },
    window: { title: "Langnext", defaultSize: { width: 1040, height: 720 } },
  };

  const dev = buildDevManifest(manifest, rootDir, devDir);
  assert.equal(dev.id, DEV_APP_ID);
  assert.equal(dev.name, DEV_APP_NAME);
  assert.equal(dev.window.title, DEV_APP_NAME);
  assert.deepEqual(dev.window.defaultSize, { width: 1040, height: 720 });
  assert.equal("updater" in dev, false);
  assert.equal(dev.dependencies["langnext-native"].path, "../../ext/langnext-native");
  assert.deepEqual(dev.dependencies.other, { version: "1.0.0" });
  assert.equal(manifest.id, "com.langnext");
  assert.ok(manifest.updater);
});

test("prepareDevApp mirrors source directories as real files, keeps caches linked, and prunes stale files", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "langnext-dev-prep-"));
  try {
    fs.writeFileSync(
      path.join(rootDir, "nsh.json"),
      JSON.stringify({
        id: "com.langnext",
        name: "Langnext",
        version: "0.6.0",
        updater: { github: "owner/repo", publicKey: "abc" },
        dependencies: { "langnext-native": { path: "ext/langnext-native" } },
        window: { title: "Langnext" },
      }),
    );
    fs.writeFileSync(path.join(rootDir, "App.tsx"), "export default () => null;\n");
    fs.writeFileSync(path.join(rootDir, "theme.json"), "{}\n");
    fs.writeFileSync(path.join(rootDir, "package.json"), "{}\n");
    for (const dir of ["src", "assets", "locales", "ext"]) {
      fs.mkdirSync(path.join(rootDir, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(rootDir, "src", "main.ts"), "export const v = 1;\n");
    fs.writeFileSync(path.join(rootDir, "assets", "icon.svg"), "<svg/>\n");
    fs.writeFileSync(path.join(rootDir, "locales", "en.yml"), "hello: hi\n");

    const devDir = path.join(rootDir, DEV_RELATIVE_DIR);
    fs.mkdirSync(devDir, { recursive: true });
    for (const stale of ["ext", "src"]) {
      fs.symlinkSync(
        path.join(rootDir, stale),
        path.join(devDir, stale),
        process.platform === "win32" ? "junction" : "dir",
      );
    }

    assert.equal(prepareDevApp(rootDir), DEV_RELATIVE_DIR);
    assert.equal(fs.lstatSync(path.join(devDir, "src")).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(path.join(devDir, "assets")).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(path.join(devDir, "locales")).isSymbolicLink(), false);
    assert.equal(
      fs.readFileSync(path.join(devDir, "src", "main.ts"), "utf8"),
      "export const v = 1;\n",
    );

    // Re-running propagates edits and deletes removed files without touching source dirs.
    fs.writeFileSync(path.join(rootDir, "src", "main.ts"), "export const v = 2;\n");
    fs.writeFileSync(path.join(devDir, "src", "stale.ts"), "old\n");
    assert.equal(prepareDevApp(rootDir), DEV_RELATIVE_DIR);

    const written = JSON.parse(fs.readFileSync(path.join(devDir, "nsh.json"), "utf8"));
    assert.equal(written.id, DEV_APP_ID);
    assert.equal(written.dependencies["langnext-native"].path, "../../ext/langnext-native");
    assert.equal(fs.existsSync(path.join(devDir, "ext")), false);
    assert.equal(fs.existsSync(path.join(rootDir, "ext")), true);
    assert.ok(fs.lstatSync(path.join(devDir, "target")).isSymbolicLink());
    assert.equal(
      fs.readFileSync(path.join(devDir, "src", "main.ts"), "utf8"),
      "export const v = 2;\n",
    );
    assert.equal(fs.existsSync(path.join(devDir, "src", "stale.ts")), false);
    assert.equal(fs.readFileSync(path.join(devDir, "assets", "icon.svg"), "utf8"), "<svg/>\n");
    assert.equal(fs.readFileSync(path.join(devDir, "locales", "en.yml"), "utf8"), "hello: hi\n");
    assert.equal(
      fs.readFileSync(path.join(devDir, "App.tsx"), "utf8"),
      "export default () => null;\n",
    );
    assert.ok(fs.existsSync(path.join(devDir, "tsconfig.json")));
  } finally {
    const devDir = path.join(rootDir, DEV_RELATIVE_DIR);
    if (fs.existsSync(devDir)) {
      for (const name of fs.readdirSync(devDir)) {
        const entry = path.join(devDir, name);
        if (fs.lstatSync(entry).isSymbolicLink()) {
          try {
            fs.unlinkSync(entry);
          } catch {
            fs.rmdirSync(entry);
          }
        }
      }
    }
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
