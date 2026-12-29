import { inspect } from "node:util";
import { createPublicClient } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../../src/config/env.js";
import { getTransportForChain } from "../../src/config/wallet-factory.js";

const KEY = "made-up-key";
const UNREACHABLE = new TypeError("fetch failed");
UNREACHABLE.cause = UNREACHABLE;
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

  it.each([`user:${KEY}`, `:${KEY}`, `user:100%${KEY}`])(
    "can contain a login (%s)",
    async (login) => {
      fetchMock.mockResolvedValue(Response.json({ jsonrpc: "2.0", id: 1, result: "0x2105" }));
      await askServer(`https://${login}@rpc.example/v3/id`);

      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(String(url)).toBe("https://rpc.example/v3/id");
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Basic ${btoa(login)}`);
    }
  );

  it.each<[string, () => Promise<Response>]>([
    ["refuses", async () => new Response("no", { status: 401 })],
    ["sends an error", async () => Response.json({ error: { code: -32611, message: "no" } })],
    ["can't be reached", () => Promise.reject(UNREACHABLE)],
  ])("stays out of the error when the server %s", async (_case, answer) => {
    fetchMock.mockImplementation(answer);
    for (const address of [`https://rpc.example/v2/${KEY}`, `https://user:${KEY}@rpc.example`]) {
      const error = await askServer(address).catch((e: unknown) => String(e));
      expect(error).toContain("https://rpc.example");
      expect(error).not.toContain(KEY);
    }
  });

  it.each<[string, (text: string) => Response]>([
    ["page", (text) => new Response(text, { status: 404, headers: { "Content-Location": text } })],
    ["error", (text) => Response.json({ error: { code: -32611, message: text } })],
  ])("stays out of a server's %s that repeats it", async (_case, answer) => {
    const repeated = {
      part: `v2/${KEY}`,
      cutOff: KEY.slice(0, 9),
      withSeparators: "x/y=z+w%2F1",
      decoded: "x/y=z+w/1",
      withSpaces: "x/y=z w/1",
      user: "made+up+user",
      userWithSpaces: "made up user",
      password: "made+up%2Fpass",
      passwordWithSpaces: "made up/pass",
      login: btoa("made+up+user:made+up/pass"),
    };
    const texts = Object.values(repeated);
    fetchMock.mockImplementation(async () => answer(`No v2 for ${texts.join(", ")}.`));
    const address = `https://made+up+user:made+up%2Fpass@rpc.example/v2/${KEY}?token=x/y=z+w%2F1`;
    const error = await askServer(address).catch((e: unknown) => e);
    expect(error).toMatchObject({
      details: expect.stringContaining(`No v2 for ${texts.map(() => "***").join(", ")}.`),
    });
    expect(error).not.toHaveProperty("headers");
    const everything = inspect(error, { depth: 9 });
    for (const text of texts) expect(everything).not.toContain(text);
  });

  it("stays out of everything that a server sends with its error", async () => {
    const error = {
      [KEY]: KEY,
      list: [KEY, { [KEY]: 1 }],
      number: 1234567890,
      short: "v2",
      no: null,
    };
    const answer = { code: KEY, message: "no", data: error, ...error };
    fetchMock.mockImplementation(async () => Response.json({ error: answer }));
    const result = await askServer(`https://rpc.example/v2/${KEY}/1234567890`).catch((e) => e);

    const hidden = {
      "***": "***",
      list: ["***", { "***": 1 }],
      number: "***",
      short: "v2",
      no: null,
    };
    expect(result.walk()).toMatchObject({ code: "***", message: "no", data: hidden, ...hidden });
    const everything = inspect(result, { depth: 9 });
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain("1234567890");
  });

  it.each([
    `rpc.example/v2/${KEY}`,
    `localhost:8545/${KEY}`,
    `httpss://rpc.example/v2/${KEY}`,
    `http:rpc.example/v2/${KEY}`,
  ])("stays out of the error when it is wrong (%s)", (address) => {
    expect(() => askServer(address)).toThrow(
      "RPC_URL and RPC_URL_<chain ID> have to start with http:// or https://"
    );
  });
});
