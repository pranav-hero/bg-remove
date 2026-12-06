import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "shared/**/*.test.ts", "src/**/*.test.ts", "electron/**/*.test.ts"],
    testTimeout: 20000,
    fileParallelism: false,
    poolOptions: {
      forks: { execArgv: ["--expose-gc"] },
    },
  },
});
