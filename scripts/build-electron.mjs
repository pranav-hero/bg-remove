import { buildElectron } from "./electron-build.mjs";

await buildElectron({ sourcemap: process.argv.includes("--sourcemap") });
