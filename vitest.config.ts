import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      WEB3AGENT_RESUME_STATE_SECRETS: "web3agent-vitest-resume-state-secret-v1",
    },
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/run-folder.ts"],
    setupFiles: ["tests/setup.ts"],
    // Many tests load the whole server, which takes a while on a busy machine
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["src/**/*.ts"],
    },
  },
});
