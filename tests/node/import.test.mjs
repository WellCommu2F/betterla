import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { loadPackage } from "../../scripts/lib/validate.mjs";
import { copyContent, makeNextPackage, readCurrent, ROOT, tempDir, zipPackage } from "./helpers.mjs";

function runImport(args, env) {
  return spawnSync(process.execPath, [path.join(ROOT, "scripts/import.mjs"), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function prepareRoot() {
  const root = tempDir("betterla-root-");
  copyContent(path.join(root, "content"));
  fs.mkdirSync(path.join(root, "approvals"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "approvals/approvals.json"), path.join(root, "approvals/approvals.json"));
  return root;
}

test("dry-run 列出新增/修订但不写内容", () => {
  const root = prepareRoot();
  const pkg = makeNextPackage();
  const zip = zipPackage(pkg.dir, path.join(tempDir(), "next.zip"));
  const before = loadPackage(path.join(root, "content")).contentSha256;
  const out = runImport([zip, "--dry-run", "--json"], { BETTERLA_ROOT: root });
  assert.equal(out.status, 0, out.stderr);
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.diff.counts.units, 1);
  assert.equal(parsed.diff.counts.tasks, 1);
  assert.equal(parsed.mode, "dry-run");
  assert.equal(loadPackage(path.join(root, "content")).contentSha256, before);
  assert.ok(!fs.existsSync(path.join(root, "imports", "history.json")));
});

test("--apply --yes 原子应用并保留备份与历史", () => {
  const root = prepareRoot();
  const base = readCurrent();
  const nextRelease = base.manifest.release_version + 1;
  const nextId = `la.web.build.${String(nextRelease).padStart(3, "0")}`;
  const pkg = makeNextPackage();
  const zip = zipPackage(pkg.dir, path.join(tempDir(), "next.zip"));
  const out = runImport([zip, "--apply", "--yes"], { BETTERLA_ROOT: root });
  assert.equal(out.status, 0, out.stderr);
  const installed = loadPackage(path.join(root, "content"));
  assert.equal(installed.manifest.release_version, nextRelease);
  assert.equal(installed.content.units.length, base.content.units.length + 1);
  assert.equal(installed.content.tasks.length, base.content.tasks.length + 1);
  assert.ok(installed.content.units.some((u) => u.unit_id === "la.unit.independence"));
  const history = JSON.parse(fs.readFileSync(path.join(root, "imports", "history.json"), "utf8"));
  assert.equal(history.length, 1);
  assert.equal(history[0].release_version, nextRelease);
  assert.ok(fs.existsSync(path.join(root, history[0].backup)));
  assert.ok(fs.existsSync(path.join(root, "imports", "packages", `${nextId}-r${nextRelease}.zip`)));
});

test("重复导入同一快照不产生重复对象", () => {
  const root = prepareRoot();
  const base = readCurrent();
  const pkg = makeNextPackage();
  const zip = zipPackage(pkg.dir, path.join(tempDir(), "next.zip"));
  assert.equal(runImport([zip, "--apply", "--yes"], { BETTERLA_ROOT: root }).status, 0);
  const out = runImport([zip, "--apply", "--yes"], { BETTERLA_ROOT: root });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /重复导入/);
  assert.equal(loadPackage(path.join(root, "content")).content.tasks.length, base.content.tasks.length + 1);
});

test("损坏 SHA 的包被拒绝且不改内容", () => {
  const root = prepareRoot();
  const pkg = makeNextPackage();
  const manifestFile = path.join(pkg.dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.content_sha256 = "0".repeat(64);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const zip = zipPackage(pkg.dir, path.join(tempDir(), "bad.zip"));
  const before = loadPackage(path.join(root, "content")).contentSha256;
  const out = runImport([zip, "--apply", "--yes"], { BETTERLA_ROOT: root });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /哈希不匹配/);
  assert.equal(loadPackage(path.join(root, "content")).contentSha256, before);
});

test("ZIP 目录穿越被拒绝", () => {
  const bad = path.join(tempDir(), "evil.zip");
  fs.writeFileSync(
    bad,
    Buffer.from(
      zipSync({
        "manifest.json": new Uint8Array(Buffer.from("{}")),
        "../evil.json": new Uint8Array(Buffer.from("{}")),
      })
    )
  );
  const root = prepareRoot();
  const out = runImport([bad, "--dry-run"], { BETTERLA_ROOT: root });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /不安全路径/);
});
