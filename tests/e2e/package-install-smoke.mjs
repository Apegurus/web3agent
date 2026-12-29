import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function run(command, args, cwd, env = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      ...env,
    },
  });

  if (result.status !== 0) {
    throw new Error(
      [`Command failed: ${command} ${args.join(" ")}`, result.stdout.trim(), result.stderr.trim()]
        .filter(Boolean)
        .join("\n")
    );
  }

  return `${result.stdout}${result.stderr}`.trim();
}

const target = process.argv[2];
if (!target) {
  throw new Error("Usage: node tests/e2e/package-install-smoke.mjs <tarball or npm version>");
}

const installRoot = mkdtempSync(join(tmpdir(), "web3agent-install-smoke-"));
const npmCache = join(installRoot, ".npm-cache");

try {
  writeFileSync(
    join(installRoot, "package.json"),
    JSON.stringify(
      {
        name: "web3agent-install-smoke",
        private: true,
        type: "module",
      },
      null,
      2
    )
  );

  run("npm", ["install", existsSync(target) ? resolve(target) : target], installRoot, {
    npm_config_cache: npmCache,
  });

  const installedPackage = JSON.parse(
    readFileSync(join(installRoot, "node_modules", "web3agent", "package.json"), "utf-8")
  );
  if (existsSync(join(installRoot, "node_modules", "web3agent", "examples", "agent-playground"))) {
    throw new Error(
      "Unexpected published example: examples/agent-playground should not ship in the tarball"
    );
  }

  const versionOutput = run("node", ["node_modules/.bin/web3agent", "--version"], installRoot);
  if (!versionOutput.includes(`web3agent ${installedPackage.version}`)) {
    throw new Error(`Unexpected version output: ${versionOutput}`);
  }

  const helpOutput = run("node", ["node_modules/.bin/web3agent", "--help"], installRoot);
  if (!helpOutput.includes("Usage:")) {
    throw new Error(`Unexpected help output: ${helpOutput}`);
  }

  const importOutput = run(
    "node",
    [
      "--input-type=module",
      "-e",
      "const mod = await import('web3agent'); console.log([typeof mod.parseEnv, typeof mod.setConfig, typeof mod.pollSwapStatus].join(' '));",
    ],
    installRoot
  );

  if (!importOutput.startsWith("function function function")) {
    throw new Error(`Unexpected root export output: ${importOutput}`);
  }

  // Start the server the way an agent host does and ask for its tools.
  const toolOutput = run(
    "node",
    [
      "--input-type=module",
      "-e",
      `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
       import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
       const client = new Client({ name: "install-smoke", version: "1.0.0" });
       await client.connect(
         new StdioClientTransport({ command: "node", args: ["node_modules/.bin/web3agent"] })
       );
       const { tools } = await client.listTools();
       await client.close();
       console.log(tools.map((tool) => tool.name).join(" "));`,
    ],
    installRoot,
    { HOME: installRoot }
  );
  const tools = toolOutput.split("\n")[0].split(" ");
  const missing = [
    "evm_get_balance",
    "lifi_get_quote",
    "orbs_get_quote",
    "resolve_token",
    "transaction_confirm",
  ].filter((name) => !tools.includes(name));
  if (missing.length > 0) {
    throw new Error(`The server started without ${missing.join(", ")}: ${toolOutput}`);
  }

  console.log(`web3agent ${installedPackage.version} installs, starts and lists its tools`);
} finally {
  rmSync(installRoot, { recursive: true, force: true });
}
