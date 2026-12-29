import { beforeEach, describe, expect, it, vi } from "vitest";

const viemAccountMocks = vi.hoisted(() => ({
  generatePrivateKey: vi.fn(),
  privateKeyToAccount: vi.fn(),
  generateMnemonic: vi.fn(),
  mnemonicToAccount: vi.fn(),
  english: {},
}));

const configMocks = vi.hoisted(() => ({
  getConfig: vi.fn().mockReturnValue({ chainId: 1 }),
  tryGetConfig: vi.fn().mockReturnValue({ chainId: 1 }),
}));

const persistenceMocks = vi.hoisted(() => ({
  activateWallet: vi.fn(),
  deactivateWallet: vi.fn(),
  deletePersistedWallet: vi.fn(),
  getWalletState: vi.fn(),
  getActiveAccount: vi.fn(),
  hasPersistedWalletKey: vi.fn().mockReturnValue(false),
}));

const backendSelectorMocks = vi.hoisted(() => ({
  getWalletBackend: vi.fn(),
}));

const confirmationQueueMock = vi.hoisted(() => ({
  enabled: true,
  enqueue: vi.fn(),
  deny: vi.fn(),
  list: vi.fn(),
  pruneExpired: vi.fn(),
  registerExecutor: vi.fn(),
}));

const agentVisibleSecretsMocks = vi.hoisted(() => ({
  isAgentVisibleSecretsEnabled: vi.fn().mockReturnValue(true),
  getAgentVisibleSecretsDisabledMessage: vi
    .fn()
    .mockReturnValue(
      "Exposing wallet secrets to an AI agent's inference context is disabled by default. Set WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS=1 to allow secrets to be returned in API responses visible to the agent."
    ),
}));

vi.mock("viem/accounts", () => ({
  english: viemAccountMocks.english,
  generatePrivateKey: (...args: unknown[]) => viemAccountMocks.generatePrivateKey(...args),
  privateKeyToAccount: (...args: unknown[]) => viemAccountMocks.privateKeyToAccount(...args),
  generateMnemonic: (...args: unknown[]) => viemAccountMocks.generateMnemonic(...args),
  mnemonicToAccount: (...args: unknown[]) => viemAccountMocks.mnemonicToAccount(...args),
}));

vi.mock("../../src/wallet/persistence.js", () => persistenceMocks);

vi.mock("../../src/wallet/backend-selector.js", () => backendSelectorMocks);

vi.mock("../../src/wallet/confirmation.js", () => ({
  confirmationQueue: confirmationQueueMock,
  registerExecutor: (...args: unknown[]) => confirmationQueueMock.registerExecutor(...args),
}));

vi.mock("../../src/tools/utility/index.js", () => ({
  listSupportedChains: vi.fn(),
  serverStatus: vi.fn(),
}));

vi.mock("../../src/config/env.js", () => ({
  getConfig: (...args: unknown[]) => configMocks.getConfig(...args),
  tryGetConfig: (...args: unknown[]) => configMocks.tryGetConfig(...args),
}));

vi.mock("../../src/wallet/agent-visible-secrets.js", () => ({
  isAgentVisibleSecretsEnabled: (...args: unknown[]) =>
    agentVisibleSecretsMocks.isAgentVisibleSecretsEnabled(...args),
  getAgentVisibleSecretsDisabledMessage: (...args: unknown[]) =>
    agentVisibleSecretsMocks.getAgentVisibleSecretsDisabledMessage(...args),
}));

describe("wallet tool handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistenceMocks.activateWallet.mockReset();
    persistenceMocks.deactivateWallet.mockReset();
    persistenceMocks.deletePersistedWallet.mockReset();
    persistenceMocks.getWalletState.mockReset();
    persistenceMocks.getActiveAccount.mockReset();
    persistenceMocks.hasPersistedWalletKey.mockReset();
    confirmationQueueMock.enqueue.mockReset();
    confirmationQueueMock.deny.mockReset();
    confirmationQueueMock.list.mockReset();
    confirmationQueueMock.pruneExpired.mockReset();
    agentVisibleSecretsMocks.isAgentVisibleSecretsEnabled.mockReturnValue(true);
    confirmationQueueMock.enabled = true;
    confirmationQueueMock.enqueue.mockReturnValue({
      queued: true,
      id: "pending-op-id",
      summary: "Queued [wallet_set_confirmation]: Disable write confirmation",
    });
    confirmationQueueMock.list.mockReturnValue([]);
    confirmationQueueMock.deny.mockReturnValue(false);
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "private-key",
      chainId: 8453,
      address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    persistenceMocks.getActiveAccount.mockReturnValue({
      address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    });
    persistenceMocks.hasPersistedWalletKey.mockReturnValue(false);
    backendSelectorMocks.getWalletBackend.mockReturnValue({
      info: {
        type: "legacy",
        reason: "OWS wallet backend unavailable; using legacy persistence fallback",
      },
    });
  });

  it("walletGenerate returns address, privateKey, and warning", async () => {
    viemAccountMocks.generatePrivateKey.mockReturnValue(
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    );
    viemAccountMocks.privateKeyToAccount.mockReturnValue({
      address: "0x1111111111111111111111111111111111111111",
    });

    const { walletGenerate } = await import("../../src/tools/wallet/index.js");
    const result = await walletGenerate();

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.address).toBe("0x1111111111111111111111111111111111111111");
    expect(payload.privateKey).toBe(
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    );
    expect(payload.warning).toContain("Private key returned once");
  });

  it("walletGenerateMnemonic returns mnemonic, firstAddress, and warning", async () => {
    viemAccountMocks.generateMnemonic.mockReturnValue(
      "test test test test test test test test test test test junk"
    );
    viemAccountMocks.mnemonicToAccount.mockReturnValue({
      address: "0x2222222222222222222222222222222222222222",
    });

    const { walletGenerateMnemonic } = await import("../../src/tools/wallet/index.js");
    const result = await walletGenerateMnemonic();

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.mnemonic).toBe("test test test test test test test test test test test junk");
    expect(payload.firstAddress).toBe("0x2222222222222222222222222222222222222222");
    expect(payload.warning).toContain("Mnemonic returned once");
  });

  it("walletFromMnemonic returns derived address and path for valid mnemonic", async () => {
    viemAccountMocks.mnemonicToAccount.mockReturnValue({
      address: "0x3333333333333333333333333333333333333333",
    });

    const { walletFromMnemonic } = await import("../../src/tools/wallet/index.js");
    const result = await walletFromMnemonic({
      mnemonic: "test test test test test test test test test test test junk",
      accountIndex: 1,
      addressIndex: 2,
    });

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.address).toBe("0x3333333333333333333333333333333333333333");
    expect(payload.derivationPath).toBe("m/44'/60'/1'/0/2");
  });

  it("walletFromMnemonic returns error for invalid mnemonic", async () => {
    viemAccountMocks.mnemonicToAccount.mockImplementation(() => {
      throw new Error("Invalid mnemonic");
    });

    const { walletFromMnemonic } = await import("../../src/tools/wallet/index.js");
    const result = await walletFromMnemonic({ mnemonic: "invalid words" });

    expect(result.isError).toBe(true);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.error).toBe("MNEMONIC_RESOLVE_FAILED");
  });

  it("walletGetActive returns address, chainId, and mode", async () => {
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "private-key",
      chainId: 1,
      address: "0x4444444444444444444444444444444444444444",
    });

    const { walletGetActive } = await import("../../src/tools/wallet/index.js");
    const result = await walletGetActive();

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload).toEqual({
      address: "0x4444444444444444444444444444444444444444",
      chainId: 1,
      mode: "private-key",
    });
  });

  it("walletInfo reports OWS backend metadata and wallet state without secrets", async () => {
    const originalPassphrase = process.env.OWS_PASSPHRASE;
    process.env.OWS_PASSPHRASE = "owner-passphrase";
    backendSelectorMocks.getWalletBackend.mockReturnValue({
      info: {
        type: "ows",
        reason: "OWS wallet backend available with encrypted vault support",
        vaultPath: "~/.web3agent/ows/",
      },
    });
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "mnemonic",
      chainId: 1,
      address: "0xBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
      accountIndex: 2,
      addressIndex: 5,
    });

    try {
      const { walletInfo } = await import("../../src/tools/wallet/index.js");
      const result = await walletInfo();

      expect(result.isError).toBe(false);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload).toEqual({
        backend: "ows",
        backendReason: "OWS wallet backend available with encrypted vault support",
        vaultPath: "~/.web3agent/ows/",
        supportedChains: ["evm"],
        securityPosture: "encrypted-at-rest",
        passphraseConfigured: true,
        state: {
          mode: "mnemonic",
          address: "0xBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
          chainId: 1,
          accountIndex: 2,
          addressIndex: 5,
        },
      });
      const responseText = JSON.stringify(payload);
      expect(responseText).not.toContain("privateKey");
      expect(responseText).not.toContain("mnemonic phrase");
      expect(responseText).not.toContain("owner-passphrase");
    } finally {
      if (originalPassphrase === undefined) {
        // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset; assignment sets string "undefined"
        delete process.env.OWS_PASSPHRASE;
      } else {
        process.env.OWS_PASSPHRASE = originalPassphrase;
      }
    }
  });

  it("walletInfo reports the effective OWS vault path from the selected backend", async () => {
    backendSelectorMocks.getWalletBackend.mockReturnValue({
      info: {
        type: "ows",
        reason: "OWS wallet backend available with encrypted vault support",
        vaultPath: "/tmp/web3agent-custom-ows-vault",
      },
    });
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "read-only",
      address: "0x1111111111111111111111111111111111111111",
      chainId: 8453,
      accountIndex: 0,
      addressIndex: 0,
    });

    const { walletInfo } = await import("../../src/tools/wallet/index.js");
    const result = await walletInfo();

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.vaultPath).toBe("/tmp/web3agent-custom-ows-vault");
    expect(payload.state).toMatchObject({
      mode: "read-only",
      address: "0x1111111111111111111111111111111111111111",
    });
  });

  it("walletInfo reports legacy backend metadata with null vault path", async () => {
    const originalPassphrase = process.env.OWS_PASSPHRASE;
    // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset; assignment sets string "undefined"
    delete process.env.OWS_PASSPHRASE;
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "read-only",
      chainId: 8453,
      accountIndex: 0,
      addressIndex: 0,
    });

    try {
      const { walletInfo } = await import("../../src/tools/wallet/index.js");
      const result = await walletInfo();

      expect(result.isError).toBe(false);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload).toEqual({
        backend: "legacy",
        backendReason: "OWS wallet backend unavailable; using legacy persistence fallback",
        vaultPath: null,
        supportedChains: ["evm"],
        securityPosture: "legacy-wallet-json",
        passphraseConfigured: false,
        state: {
          mode: "read-only",
          address: null,
          chainId: 8453,
          accountIndex: 0,
          addressIndex: 0,
        },
      });
    } finally {
      if (originalPassphrase !== undefined) {
        process.env.OWS_PASSPHRASE = originalPassphrase;
      }
    }
  });

  it("walletInfo reports passphraseConfigured false for whitespace OWS passphrase", async () => {
    const originalPassphrase = process.env.OWS_PASSPHRASE;
    process.env.OWS_PASSPHRASE = "   ";

    try {
      const { walletInfo } = await import("../../src/tools/wallet/index.js");
      const result = await walletInfo();

      expect(result.isError).toBe(false);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.passphraseConfigured).toBe(false);
    } finally {
      if (originalPassphrase === undefined) {
        // biome-ignore lint/performance/noDelete: process.env requires delete to truly unset; assignment sets string "undefined"
        delete process.env.OWS_PASSPHRASE;
      } else {
        process.env.OWS_PASSPHRASE = originalPassphrase;
      }
    }
  });

  it("walletInfo reports passphraseConfigured from runtime config when set", async () => {
    Reflect.deleteProperty(process.env, "OWS_PASSPHRASE");
    configMocks.getConfig.mockReturnValue({
      chainId: 1,
      owsPassphrase: "from-config",
    });
    const { walletInfo } = await import("../../src/tools/wallet/index.js");
    const result = await walletInfo();
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.passphraseConfigured).toBe(true);
  });

  it("walletInfo falls back to process.env for the CLI/MCP server path", async () => {
    process.env.OWS_PASSPHRASE = "from-env";
    configMocks.getConfig.mockReturnValue({
      chainId: 1,
      owsPassphrase: undefined,
    });
    const { walletInfo } = await import("../../src/tools/wallet/index.js");
    const result = await walletInfo();
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.passphraseConfigured).toBe(true);
    Reflect.deleteProperty(process.env, "OWS_PASSPHRASE");
  });

  it("walletInfo returns WALLET_INFO_FAILED when backend metadata cannot be read", async () => {
    backendSelectorMocks.getWalletBackend.mockImplementation(() => {
      throw new Error("backend selection failed");
    });

    const { walletInfo } = await import("../../src/tools/wallet/index.js");
    const result = await walletInfo();

    expect(result.isError).toBe(true);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.error).toBe("WALLET_INFO_FAILED");
    expect(payload.message).toBe("backend selection failed");
  });

  it("registers wallet_info as a read-only wallet tool", async () => {
    const { getWalletToolDefinitions } = await import("../../src/tools/register.js");

    const definition = getWalletToolDefinitions().find((tool) => tool.name === "wallet_info");

    expect(definition).toBeDefined();
    expect(definition?.category).toBe("wallet");
    expect(definition?.annotations).toEqual({ readOnlyHint: true });
    expect(definition?.riskLevel).toBeUndefined();
  });

  it("walletActivate returns pending_confirmation when confirmation is enabled", async () => {
    confirmationQueueMock.enabled = true;

    const { walletActivate } = await import("../../src/tools/wallet/index.js");
    const result = await walletActivate({
      privateKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });

    expect(result.isError).toBe(false);
    expect(confirmationQueueMock.enqueue).toHaveBeenCalledTimes(1);
    expect(persistenceMocks.activateWallet).not.toHaveBeenCalled();
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.status).toBe("pending_confirmation");
    expect(payload.id).toBe("pending-op-id");
  });

  it("walletActivate works from read-only mode (first activation)", async () => {
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "read-only",
      chainId: 8453,
      address: "0x1234567890123456789012345678901234567890",
      accountIndex: 0,
      addressIndex: 0,
    });
    confirmationQueueMock.enabled = false;
    confirmationQueueMock.enqueue.mockReturnValue({
      queued: false,
      id: null,
      summary: "Confirmation bypassed",
    });
    persistenceMocks.activateWallet.mockResolvedValue({
      address: "0x5555555555555555555555555555555555555555",
      chainId: 8453,
      mode: "private-key",
    });

    const { walletActivate } = await import("../../src/tools/wallet/index.js");
    const result = await walletActivate({
      privateKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.address).toBe("0x5555555555555555555555555555555555555555");
    expect(payload.mode).toBe("private-key");
  });

  it("walletActivate enqueues with walletAddress=undefined from read-only runtime state (H1 invariant)", async () => {
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "read-only",
      chainId: 8453,
      address: "0x1234567890123456789012345678901234567890",
      accountIndex: 0,
      addressIndex: 0,
    });
    confirmationQueueMock.enabled = true;
    let enqueuedWalletAddress: string | undefined = "sentinel";
    confirmationQueueMock.enqueue.mockImplementation(
      (_type, _description, _params, _executor, walletAddress) => {
        enqueuedWalletAddress = walletAddress;
        return {
          queued: true,
          id: "pending-op-id",
          summary: "Confirmation queued",
        };
      }
    );

    const { walletActivate } = await import("../../src/tools/wallet/index.js");
    const result = await walletActivate({
      privateKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });

    expect(result.isError).toBe(false);
    expect(enqueuedWalletAddress).toBeUndefined();
  });

  it("walletActivate does not pass secrets in enqueue params", async () => {
    confirmationQueueMock.enabled = true;

    const { walletActivate } = await import("../../src/tools/wallet/index.js");
    await walletActivate({
      privateKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });

    const enqueueParams = confirmationQueueMock.enqueue.mock.calls[0][2] as Record<string, unknown>;
    expect(enqueueParams).not.toHaveProperty("privateKey");
    expect(enqueueParams).not.toHaveProperty("mnemonic");
    expect(enqueueParams.source).toBe("private-key");
  });

  it("walletActivate activates directly when confirmation is disabled", async () => {
    confirmationQueueMock.enabled = false;
    confirmationQueueMock.enqueue.mockReturnValue({
      queued: false,
      id: null,
      summary: "Confirmation bypassed",
    });
    persistenceMocks.activateWallet.mockResolvedValue({
      address: "0x5555555555555555555555555555555555555555",
      chainId: 8453,
      mode: "private-key",
    });

    const { walletActivate } = await import("../../src/tools/wallet/index.js");
    const result = await walletActivate({
      privateKey: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    expect(result.isError).toBe(false);
    expect(confirmationQueueMock.enqueue).toHaveBeenCalledTimes(1);
    expect(persistenceMocks.activateWallet).toHaveBeenCalledWith({
      privateKey: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      mnemonic: undefined,
      accountIndex: undefined,
      addressIndex: undefined,
    });
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload).toEqual({
      address: "0x5555555555555555555555555555555555555555",
      chainId: 8453,
      mode: "private-key",
    });
  });

  it("walletDeactivate is a no-op-safe idempotent operation from read-only mode with no persisted key", async () => {
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "read-only",
      chainId: 8453,
      address: "0x1234567890123456789012345678901234567890",
      accountIndex: 0,
      addressIndex: 0,
    });
    persistenceMocks.deactivateWallet.mockResolvedValue(undefined);
    persistenceMocks.hasPersistedWalletKey.mockReturnValue(false);
    confirmationQueueMock.enabled = true;

    const { walletDeactivate } = await import("../../src/tools/wallet/index.js");
    const result = await walletDeactivate();

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.mode).toBeDefined();
    expect(persistenceMocks.deactivateWallet).toHaveBeenCalledTimes(1);
    // Confirmation queue must NOT have been used — true no-op short-circuit.
    expect(confirmationQueueMock.enqueue).not.toHaveBeenCalled();
  });

  it("walletDeactivate stays session-local and skips confirmation even when persisted wallet material exists", async () => {
    persistenceMocks.getWalletState.mockReturnValue({
      mode: "read-only",
      chainId: 8453,
      address: "0x1234567890123456789012345678901234567890",
      accountIndex: 0,
      addressIndex: 0,
    });
    persistenceMocks.deactivateWallet.mockResolvedValue(undefined);
    persistenceMocks.hasPersistedWalletKey.mockReturnValue(true);
    confirmationQueueMock.enabled = true;

    const { walletDeactivate } = await import("../../src/tools/wallet/index.js");
    const result = await walletDeactivate();

    expect(result.isError).toBe(false);
    expect(confirmationQueueMock.enqueue).not.toHaveBeenCalled();
    expect(persistenceMocks.deactivateWallet).toHaveBeenCalledTimes(1);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.message).toContain("session");
  });

  it("walletDelete returns pending_confirmation when confirmation is enabled", async () => {
    confirmationQueueMock.enabled = true;
    confirmationQueueMock.enqueue.mockReturnValueOnce({
      queued: true,
      id: "wallet-delete-op",
      summary: "Delete persisted wallet",
    });

    const { walletDelete } = await import("../../src/tools/wallet/index.js");
    const result = await walletDelete();

    expect(result.isError).toBe(false);
    expect(persistenceMocks.deletePersistedWallet).not.toHaveBeenCalled();
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.status).toBe("pending_confirmation");
    expect(payload.id).toBe("wallet-delete-op");
  });

  it("walletDelete deletes persisted wallet material and returns read-only state", async () => {
    confirmationQueueMock.enabled = false;
    confirmationQueueMock.enqueue.mockReturnValue({
      queued: false,
      id: null,
      summary: "Confirmation bypassed",
    });
    persistenceMocks.deletePersistedWallet.mockResolvedValue(undefined);
    persistenceMocks.getWalletState.mockReturnValueOnce({
      mode: "read-only",
      chainId: 8453,
      address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      accountIndex: 0,
      addressIndex: 0,
    });

    const { walletDelete } = await import("../../src/tools/wallet/index.js");
    const result = await walletDelete();

    expect(result.isError).toBe(false);
    expect(persistenceMocks.deletePersistedWallet).toHaveBeenCalledTimes(1);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.mode).toBe("read-only");
    expect(payload.message).toContain("Permanently deleted");
  });

  it("registers wallet_delete as destructive and keeps wallet_deactivate session-local", async () => {
    const { getWalletToolDefinitions } = await import("../../src/tools/register.js");

    const deactivateDefinition = getWalletToolDefinitions().find(
      (tool) => tool.name === "wallet_deactivate"
    );
    const deleteDefinition = getWalletToolDefinitions().find(
      (tool) => tool.name === "wallet_delete"
    );

    expect(deactivateDefinition?.description).toContain("current runtime/session");
    expect(deactivateDefinition?.description).not.toContain("delete persisted key file");
    expect(deactivateDefinition?.riskLevel).toBeUndefined();
    expect(deactivateDefinition?.annotations).toEqual({ idempotentHint: true });

    expect(deleteDefinition?.description).toContain("Permanently delete persisted wallet material");
    expect(deleteDefinition?.riskLevel).toBe("destructive");
    expect(deleteDefinition?.annotations).toEqual({ destructiveHint: true });
  });

  it("walletSetConfirmation enables confirmation directly without queueing", async () => {
    confirmationQueueMock.enabled = false;

    const { walletSetConfirmation } = await import("../../src/tools/wallet/index.js");
    const result = await walletSetConfirmation({ enabled: true });

    expect(result.isError).toBe(false);
    expect(confirmationQueueMock.enabled).toBe(true);
    expect(confirmationQueueMock.enqueue).not.toHaveBeenCalled();
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.confirmationRequired).toBe(true);
    expect(payload.message).toContain("Write confirmation enabled");
  });

  it("walletSetConfirmation returns a no-op response when confirmation is already disabled", async () => {
    confirmationQueueMock.enabled = false;

    const { walletSetConfirmation } = await import("../../src/tools/wallet/index.js");
    const result = await walletSetConfirmation({ enabled: false });

    expect(result.isError).toBe(false);
    expect(confirmationQueueMock.enabled).toBe(false);
    expect(confirmationQueueMock.enqueue).not.toHaveBeenCalled();
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.confirmationRequired).toBe(false);
    expect(payload.message).toContain("already disabled");
  });

  it("walletSetConfirmation queues disabling confirmation when it is currently enabled", async () => {
    confirmationQueueMock.enabled = true;

    const { walletSetConfirmation } = await import("../../src/tools/wallet/index.js");
    const result = await walletSetConfirmation({ enabled: false });

    expect(result.isError).toBe(false);
    expect(confirmationQueueMock.enabled).toBe(true);
    expect(confirmationQueueMock.enqueue).toHaveBeenCalledTimes(1);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.status).toBe("pending_confirmation");
    expect(payload.id).toBe("pending-op-id");
  });

  it("transactionList returns empty list when there are no pending operations", async () => {
    confirmationQueueMock.list.mockReturnValue([]);

    const { transactionList } = await import("../../src/tools/wallet/index.js");
    const result = await transactionList();

    expect(result.isError).toBe(false);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.count).toBe(0);
    expect(payload.operations).toEqual([]);
    expect(confirmationQueueMock.pruneExpired).toHaveBeenCalled();
  });

  it("transactionDeny returns NOT_FOUND for unknown ID", async () => {
    confirmationQueueMock.deny.mockReturnValue(false);

    const { transactionDeny } = await import("../../src/tools/wallet/index.js");
    const result = await transactionDeny({ id: "unknown-id" });

    expect(result.isError).toBe(true);
    const payload = JSON.parse((result.content[0] as { text: string }).text);
    expect(payload.error).toBe("NOT_FOUND");
  });

  describe("agent-visible secrets gating", () => {
    beforeEach(() => {
      agentVisibleSecretsMocks.isAgentVisibleSecretsEnabled.mockReturnValue(false);
    });

    it("walletGenerate returns AGENT_VISIBLE_SECRETS_DISABLED when secrets are disabled", async () => {
      const { walletGenerate } = await import("../../src/tools/wallet/index.js");
      const result = await walletGenerate();
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("AGENT_VISIBLE_SECRETS_DISABLED");
    });

    it("walletGenerateMnemonic returns AGENT_VISIBLE_SECRETS_DISABLED when secrets are disabled", async () => {
      const { walletGenerateMnemonic } = await import("../../src/tools/wallet/index.js");
      const result = await walletGenerateMnemonic();
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("AGENT_VISIBLE_SECRETS_DISABLED");
    });

    it("walletFromMnemonic returns AGENT_VISIBLE_SECRETS_DISABLED when secrets are disabled", async () => {
      const { walletFromMnemonic } = await import("../../src/tools/wallet/index.js");
      const result = await walletFromMnemonic({
        mnemonic: "test test test test test test test test test test test junk",
      });
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("AGENT_VISIBLE_SECRETS_DISABLED");
    });

    it("walletDeriveAddresses returns AGENT_VISIBLE_SECRETS_DISABLED when secrets are disabled", async () => {
      const { walletDeriveAddresses } = await import("../../src/tools/wallet/index.js");
      const result = await walletDeriveAddresses({
        mnemonic: "test test test test test test test test test test test junk",
        count: 3,
      });
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("AGENT_VISIBLE_SECRETS_DISABLED");
    });

    it("walletActivate returns AGENT_VISIBLE_SECRETS_DISABLED when input includes privateKey", async () => {
      const { walletActivate } = await import("../../src/tools/wallet/index.js");
      const result = await walletActivate({
        privateKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      });
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("AGENT_VISIBLE_SECRETS_DISABLED");
    });

    it("walletActivate returns AGENT_VISIBLE_SECRETS_DISABLED when input includes mnemonic", async () => {
      const { walletActivate } = await import("../../src/tools/wallet/index.js");
      const result = await walletActivate({
        mnemonic: "test test test test test test test test test test test junk",
      });
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("AGENT_VISIBLE_SECRETS_DISABLED");
    });

    it("walletActivate validates undefined secret fields before agent-visible secret gating", async () => {
      const { walletActivate } = await import("../../src/tools/wallet/index.js");
      const result = await walletActivate({
        privateKey: undefined,
      });
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.error).toBe("INVALID_PARAMS");
      expect(payload.message).toContain("Either privateKey or mnemonic must be provided");
    });

    it("gated tools include the disabled message mentioning the env var", async () => {
      const { walletGenerate } = await import("../../src/tools/wallet/index.js");
      const result = await walletGenerate();
      expect(result.isError).toBe(true);
      const payload = JSON.parse((result.content[0] as { text: string }).text);
      expect(payload.message).toContain("WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS");
    });

    it("walletInfo is not gated by agent-visible secrets", async () => {
      const { walletInfo } = await import("../../src/tools/wallet/index.js");
      const result = await walletInfo();
      expect(result.isError).toBe(false);
    });

    it("walletGetActive is not gated by agent-visible secrets", async () => {
      const { walletGetActive } = await import("../../src/tools/wallet/index.js");
      const result = await walletGetActive();
      expect(result.isError).toBe(false);
    });

    it("walletDeactivate is not gated by agent-visible secrets", async () => {
      persistenceMocks.getWalletState.mockReturnValue({
        mode: "read-only",
        chainId: 8453,
        address: null,
        accountIndex: 0,
        addressIndex: 0,
      });
      persistenceMocks.deactivateWallet.mockResolvedValue(undefined);
      persistenceMocks.hasPersistedWalletKey.mockReturnValue(false);

      const { walletDeactivate } = await import("../../src/tools/wallet/index.js");
      const result = await walletDeactivate();
      expect(result.isError).toBe(false);
    });
  });
});
