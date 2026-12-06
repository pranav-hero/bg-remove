import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = join(root, "node_modules", "next", "dist", "bin", "next");
const tsxBin = join(root, "node_modules", "tsx", "dist", "cli.mjs");

function reservePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port > 0 ? resolvePort(port) : reject(new Error("no free port"))));
    });
  });
}

const port = await reservePort().catch(() => 0);
if (!port) {
  process.stderr.write("dev: could not reserve a port for the Next dev server\n");
  process.exit(1);
}

const serverUrl = `http://127.0.0.1:${port}`;
const children = [];
let closing = false;

function run(label, args, env) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  child.once("exit", (code) => {
    if (closing) return;
    process.stderr.write(`dev: ${label} exited with code ${code ?? 1}\n`);
    shutdown(code ?? 1);
  });
  children.push(child);
}

function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) {
    if (!child.pid || child.exitCode !== null) continue;
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  }
  setTimeout(() => process.exit(code), 1200);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));

process.stdout.write(`dev: Next on ${serverUrl}\n`);
run("next", [nextBin, "dev", "--port", String(port), "--hostname", "127.0.0.1"], {});
run("electron", [tsxBin, "scripts/dev-electron.mjs"], {
  ELECTRON_START_URL: serverUrl,
  NODE_ENV: "development",
});
