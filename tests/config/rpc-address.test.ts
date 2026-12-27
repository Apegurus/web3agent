import { createPublicClient } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../../src/config/env.js";
import { getTransportForChain } from "../../src/config/wallet-factory.js";

const KEY = "made-up-key";
const fetchMock = vi.fn<typeof fetch>();

function askServer(address: string) {
  const config = parseEnv({ CHAIN_ID: "8453", RPC_URL: address });
  const transport = getTransportForChain(8453, config);
  return createPublicClient({ transport }).getChainId();
}

describe("the address of a private server", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is used as it is", async () => {
    fetchMock.mockResolvedValue(Response.json({ jsonrpc: "2.0", id: 1, result: "0x2105" }));
    const address = `https://rpc.example/v2/${KEY}?token=${KEY}`;
    await expect(askServer(address)).resolves.toBe(8453);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(address);
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });

  it.each([`user:${KEY}`, `:${KEY}`])("can contain a login (%s)", async (login) => {
    fetchMock.mockResolvedValue(Response.json({ jsonrpc: "2.0", id: 1, result: "0x2105" }));
    await askServer(`https://${login}@rpc.example/v3/id`);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://rpc.example/v3/id");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Basic ${btoa(login)}`);
  });

  it.each<[string, () => Promise<Response>]>([
    ["refuses", async () => new Response("no", { status: 401 })],
    ["sends an error", async () => Response.json({ error: { code: -32611, message: "no" } })],
    ["can't be reached", () => Promise.reject(new TypeError("fetch failed"))],
  ])(
    "stays out of the error when the server %s",
    async (_case, answer) => {
      fetchMock.mockImplementation(answer);
      for (const address of [`https://rpc.example/v2/${KEY}`, `https://user:${KEY}@rpc.example`]) {
        const error = await askServer(address).catch((e: unknown) => String(e));
        expect(error).toContain("https://rpc.example");
        expect(error).not.toContain(KEY);
      }
    },
    20_000
  );

  it.each([`rpc.example/v2/${KEY}`, `localhost:8545/${KEY}`])(
    "stays out of the error when it is incomplete (%s)",
    (address) => {
      expect(() => askServer(address)).toThrow(
        "RPC_URL and RPC_URL_<chain ID> have to start with http:// or https://"
      );
    }
  );
});
