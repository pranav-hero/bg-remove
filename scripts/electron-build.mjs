import * as esbuild from "esbuild";

export const electronEntryPoints = ["electron/main/index.ts", "electron/preload/index.ts", "electron/engine/index.ts"];

export function electronBuildOptions({ sourcemap }) {
  return {
    entryPoints: electronEntryPoints,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    outdir: "dist-electron",
    outbase: ".",
    external: ["electron", "onnxruntime-node"],
    sourcemap: sourcemap ? "linked" : false,
    logLevel: "info",
    absWorkingDir: process.cwd(),
  };
}

export async function buildElectron({ sourcemap = false } = {}) {
  await esbuild.build(electronBuildOptions({ sourcemap }));
}
