import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const electronBinary = require("electron");
const env = { ...process.env, NODE_ENV: "production" };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBinary, [".", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env,
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
