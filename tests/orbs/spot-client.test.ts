import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { querySpotOrders, submitSpotOrder } from "../../src/orbs/spot-client.js";
import { getSpotApiUrl } from "../../src/orbs/spot-config.js";
import { resetCircuitBreakers } from "../../src/utils/resilient-fetch.js";

const SPOT_API = getSpotApiUrl();

function makeFetchResponse(opts: {
  ok: boolean;
  status: number;
  json?: unknown;
  text?: string;
}): Response {
  return {
    ok: opts.ok,
    status: opts.status,
    json: () => Promise.resolve(opts.json ?? null),
    text: () => Promise.resolve(opts.text ?? ""),
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("submitSpotOrder", () => {
  it("POSTs order with signature to /orders/new", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeFetchResponse({ ok: true, status: 200, json: { id: "abc123" } }));
    vi.stubGlobal("fetch", mockFetch);

    const order = { reactor: "0xReactor", swapper: "0xSwapper" };
    const signature = { r: "0xr", s: "0xs", v: "27" };
    const url = `${SPOT_API}/orders/new`;

    const result = await submitSpotOrder({ url, order, signature });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [calledUrl, calledInit] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(url);
    expect(calledInit.method).toBe("POST");
    expect(calledInit.headers).toMatchObject({ "Content-Type": "application/json" });

    const body = JSON.parse(calledInit.body as string) as Record<string, unknown>;
    expect(body.order).toEqual(order);
    expect(body.signature).toEqual(signature);
    expect(body.status).toBe("pending");

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.response).toEqual({ id: "abc123" });
  });

  it("returns error on non-2xx response", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeFetchResponse({ ok: false, status: 400, text: "Bad Request" }));
    vi.stubGlobal("fetch", mockFetch);

    const result = await submitSpotOrder({
      url: `${SPOT_API}/orders/new`,
      order: {},
      signature: { r: "0x", s: "0x", v: "27" },
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(400);
    expect(result.response).toBe("Bad Request");
  });

  describe("when the server can't take the order", () => {
    /** Sends an order and lets as much time pass as it takes. */
    async function submit(deadline: unknown, answer: () => Promise<Response>) {
      resetCircuitBreakers();
      const fetch = vi.fn(answer);
      vi.stubGlobal("fetch", fetch);
      const submission = submitSpotOrder({
        url: `${SPOT_API}/orders/new`,
        order: { deadline },
        signature: { r: "0x", s: "0x", v: "27" },
      });
      const [result] = await Promise.allSettled([submission, vi.runAllTimersAsync()]);
      return { result, tries: fetch.mock.calls.length };
    }
    const refuse = (seconds: number) => async () =>
      new Response("busy", { status: 503, headers: { "Retry-After": String(seconds) } });
    const inSeconds = (seconds: number) => Math.floor(Date.now() / 1_000) + seconds;

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ["sends it once more after a short break", 3_600, 5, 2],
      ["doesn't send it after its deadline", 4, 5, 1],
      ["doesn't send it later than anybody expects", 3_600, 11, 1],
    ])("%s", async (_case, secondsLeft, seconds, tries) => {
      const submitted = await submit(String(inSeconds(secondsLeft)), refuse(seconds));
      expect(submitted).toMatchObject({
        tries,
        result: { status: "fulfilled", value: { ok: false, status: 503, response: "busy" } },
      });
    });

    it("doesn't send it again when the first try took too long", async () => {
      const submitted = await submit(String(inSeconds(3_600)), async () => {
        await new Promise((resolve) => setTimeout(resolve, 5 * 60_000));
        throw new TypeError("fetch failed");
      });
      expect(submitted).toMatchObject({ tries: 1, result: { status: "rejected" } });
    });

    it("sends it only once when its deadline can't be read", async () => {
      expect((await submit(inSeconds(3_600), refuse(1))).tries).toBe(2);
      const unreadable = [undefined, "", "soon", "Infinity", "1e300", "0x7fffffff"];
      for (const deadline of [...unreadable, [inSeconds(3_600)]]) {
        expect((await submit(deadline, refuse(1))).tries, String(deadline)).toBe(1);
      }
    });
  });
});

describe("querySpotOrders", () => {
  it("GETs orders by swapper", async () => {
    const mockOrders = [{ id: "order1" }, { id: "order2" }];
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeFetchResponse({ ok: true, status: 200, json: mockOrders }));
    vi.stubGlobal("fetch", mockFetch);

    const result = await querySpotOrders({ swapper: "0xSwapper" });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [calledUrl] = mockFetch.mock.calls[0] as [string];
    expect(calledUrl).toContain("swapper=0xSwapper");

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe(200);
      expect(result.orders).toEqual(mockOrders);
    }
  });

  it("GETs orders by hash", async () => {
    const mockOrders = [{ id: "order3" }];
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeFetchResponse({ ok: true, status: 200, json: mockOrders }));
    vi.stubGlobal("fetch", mockFetch);

    const result = await querySpotOrders({ hash: "0xdeadbeef" });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [calledUrl] = mockFetch.mock.calls[0] as [string];
    expect(calledUrl).toContain("hash=0xdeadbeef");

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.orders).toEqual(mockOrders);
    }
  });

  it("returns error on non-2xx", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(makeFetchResponse({ ok: false, status: 404, text: "Not Found" }));
    vi.stubGlobal("fetch", mockFetch);

    const result = await querySpotOrders({ swapper: "0xSwapper" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(404);
      expect(result.error).toBe("Not Found");
    }
  });
});
