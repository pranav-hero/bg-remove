import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { electronBuildOptions } from "./electron-build.mjs";

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const electronBinary = require("electron");
const devServerUrl = process.env.ELECTRON_START_URL ?? "";
const extraElectronArgs = (process.env.BG_ELECTRON_ARGS ?? "").split(/\s+/).filter(Boolean);

if (!devServerUrl) {
  process.stderr.write("dev-electron: ELECTRON_START_URL is required, run npm run dev\n");
  process.exit(1);
}

let electronProcess = null;
let restartTimer = null;
let initialSettled = false;
let serverReady = false;
let shuttingDown = false;
let initialBuildDone;
let initialBuildOk = false;

const buildReady = new Promise((resolveBuild) => {
  initialBuildDone = resolveBuild;
});

function waitForServer(url, deadline) {
  return new Promise((resolvePromise) => {
    const probe = () => {
      const request = fetch(url, { method: "HEAD" });
      request
        .then(() => resolvePromise(true))
        .catch(() => {
          if (Date.now() > deadline) {
            resolvePromise(false);
            return;
          }
          setTimeout(probe, 150);
        });
    };
    probe();
  });
}

function stopElectron() {
  return new Promise((resolvePromise) => {
    const child = electronProcess;
    electronProcess = null;
    if (!child || child.exitCode !== null) {
      resolvePromise();
      return;
    }
    child.once("exit", () => resolvePromise());
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolvePromise();
    }, 3000);
  });
}

function startElectron() {
  const env = { ...process.env, ELECTRON_START_URL: devServerUrl, NODE_ENV: "development" };
  delete env.ELECTRON_RUN_AS_NODE;
  electronProcess = spawn(electronBinary, [".", ...extraElectronArgs], {
    cwd: root,
    stdio: "inherit",
    env,
  });
  electronProcess.on("exit", (code) => {
    if (!shuttingDown && code === 0) process.exit(0);
  });
}

async function restart() {
  if (shuttingDown || !serverReady) return;
  await stopElectron();
  if (!shuttingDown) startElectron();
}

function scheduleRestart() {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    void restart();
  }, 200);
}

async function startBuilder() {
  const plugin = {
    name: "dev-restart",
    setup(build) {
      build.onEnd((result) => {
        if (result.errors.length > 0) {
          process.stderr.write("electron build failed, keeping the running app\n");
          if (!initialSettled) {
            initialSettled = true;
            initialBuildOk = false;
            initialBuildDone(false);
          }
          return;
        }
        if (!initialSettled) {
          initialSettled = true;
          initialBuildOk = true;
          initialBuildDone(true);
          return;
        }
        if (initialBuildOk) scheduleRestart();
      });
    },
  };
  const context = await esbuild.context({
    ...electronBuildOptions({ sourcemap: true }),
    plugins: [plugin],
  });
  await context.watch();
}

function shutdown() {
  shuttingDown = true;
  void stopElectron().then(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

void startBuilder();
const built = await buildReady;
if (!built) process.stderr.write("fix the build errors to launch electron\n");
serverReady = await waitForServer(devServerUrl, Date.now() + 60000);
if (!serverReady) process.stderr.write("next dev server did not start\n");
if (built && serverReady) startElectron();
