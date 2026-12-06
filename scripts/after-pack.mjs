import { join } from "node:path";
import { readdirSync, rmSync } from "node:fs";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";

const platformNames = { darwin: "darwin", win32: "win32", linux: "linux" };
const archNames = { ia32: "ia32", x64: "x64", armv7l: "armv7l", arm64: "arm64", universal: "universal" };

function pruneInferenceBinaries(appOutDir, platform, arch) {
  const binRoot = join(appOutDir, "resources", "app.asar.unpacked", "node_modules", "onnxruntime-node", "bin");
  for (const napi of readdirSync(binRoot)) {
    for (const osName of readdirSync(join(binRoot, napi))) {
      for (const archName of readdirSync(join(binRoot, napi, osName))) {
        if (osName !== platform || archName !== arch) {
          rmSync(join(binRoot, napi, osName, archName), { recursive: true, force: true });
        }
      }
    }
  }
}

export default async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager, arch } = context;
  const productFilename = packager.appInfo.productFilename;
  const target =
    electronPlatformName === "darwin"
      ? join(appOutDir, `${productFilename}.app`)
      : electronPlatformName === "win32"
        ? join(appOutDir, `${productFilename}.exe`)
        : join(appOutDir, packager.executableName);

  const platform = platformNames[electronPlatformName] ?? electronPlatformName;
  const archName = typeof arch === "number" ? Object.values(archNames)[arch] : archNames[arch] ?? arch;
  pruneInferenceBinaries(appOutDir, platform, archName);

  await flipFuses(target, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
}
