import { inspect } from "node:util";
import { createPublicClient } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../../src/config/env.js";
import { getTransportForChain } from "../../src/config/wallet-factory.js";

const KEY = "made-up-key";
const UNREACHABLE = new TypeError("fetch failed");
UNREACHABLE.cause = UNREACHABLE;
const fetchMock = vi.fn<typeof fetch>();

function connect(address: string) {
  const config = parseEnv({ CHAIN_ID: "8453", RPC_URL: address });
  return createPublicClient({ transport: getTransportForChain(8453, config) });
}

function askServer(address: string) {
  return connect(address).getChainId();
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

  it.each([
    [`user:${KEY}`, `user:${KEY}`],
    [`:${KEY}`, `:${KEY}`],
    ["user:100%=%2F%25", "user:100%=/%"],
  ])("can contain a login (%s)", async (typed, login) => {
    fetchMock.mockResolvedValue(Response.json({ jsonrpc: "2.0", id: 1, result: "0x2105" }));
    await askServer(`https://${typed}@rpc.example/v3/id`);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://rpc.example/v3/id");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Basic ${btoa(login)}`);
  });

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
    ["page", (text) => new Response(text, { status: 404, headers: { Location: encodeURI(text) } })],
    ["error", (text) => Response.json({ error: { code: -32611, message: text } })],
  ])("stays out of a server's %s that repeats it", async (_case, answer) => {
    const token = "cafe%2Fy=z+w/%2541ü€😀";
    const allCodes = "%63%61%66%65%2f%79%3D%7A%20%77%2F%25%34%31%C3%BC%e2%82%ac%F0%9F%98%80";
    const repeated = {
      path: `mainnet/${KEY}`,
      cutOff: KEY.slice(1, 9),
      user: "made+up+user",
      password: "made=up%2Fpass",
      login: btoa("made+up+user:made=up/pass"),
      token,
      asSent: "cafe%2Fy=z+w/%2541%C3%BC%E2%82%AC%F0%9F%98%80",
      decoded: "cafe/y=z+w/%41ü€😀",
      decodedTwice: "cafe/y=z+w/Aü€😀",
      asForm: "cafe/y=z w/%41ü€😀",
      allCodes,
      someCodes: "cafe/y%3Dz%2Bw/%2541%C3%BC€%F0%9F%98%80",
      codesOfCodes: encodeURIComponent(allCodes),
    };
    // After a percent sign, the start of these looks like a code
    const { cutOff, asSent, decoded } = repeated;
    const percentages = [cutOff, asSent, decoded].map((text) => `100%${text}`);
    const texts = [...Object.values(repeated), ...percentages];
    const hidden = texts.map((text) => (percentages.includes(text) ? "100%***" : "***"));

    fetchMock.mockImplementation(async () => answer(`No mainnet für ${texts.join(", ")}.`));
    const address = `https://made+up+user:made=up%2Fpass@rpc.example/mainnet/${KEY}?token=${token}`;
    const error = await askServer(address).catch((e: unknown) => e);
    expect(error).toMatchObject({
      details: expect.stringContaining(`No mainnet für ${hidden.join(", ")}.`),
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

  it("stays in the question of the caller", async () => {
    fetchMock.mockImplementation(async () => new Response("no", { status: 404 }));
    const params = [{ data: KEY }];
    const result = await connect(`https://rpc.example/v2/${KEY}`)
      .request({ method: "eth_call", params } as never)
      .catch((e) => e);
    expect(result.walk()).toMatchObject({ body: { params: [{ data: "***" }] } });
    expect(params).toEqual([{ data: KEY }]);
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
