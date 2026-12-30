#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function findEsbuild() {
  if (process.env.ESBUILD) return process.env.ESBUILD;
  const candidates = [
    path.join(root, "node_modules/esbuild/bin/esbuild"),
    path.join(root, "node_modules/wrangler/node_modules/esbuild/bin/esbuild"),
  ];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const wrangler = path.join(dir, "wrangler");
    if (fs.existsSync(wrangler)) {
      const real = fs.realpathSync(wrangler);
      const pkg = path.resolve(path.dirname(real), "..");
      candidates.push(path.join(pkg, "node_modules/esbuild/bin/esbuild"), path.resolve(pkg, "../esbuild/bin/esbuild"));
    }
  }
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error("esbuild not found. Install Wrangler or set ESBUILD to an esbuild executable.");
  return found;
}

run(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "--noEmit"]);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "x402-api-test-"));
try {
  const outfile = path.join(temp, "index.mjs");
  run(findEsbuild(), [
    "src/index.ts", "--bundle", "--platform=node", "--format=esm", "--packages=external",
    "--outfile=" + outfile,
  ]);
  // External packages are resolved through a symlink to the repository's dependencies.
  fs.symlinkSync(path.join(root, "node_modules"), path.join(temp, "node_modules"), "dir");
  const env = { ...process.env };
  delete env.ESBUILD;
  for (const test of ["tests/epa608.test.mjs", "tests/banks.test.mjs", "tests/expansion.test.mjs"]) {
    run(process.execPath, [test], { ...env, X402_TEST_BUNDLE: outfile });
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
