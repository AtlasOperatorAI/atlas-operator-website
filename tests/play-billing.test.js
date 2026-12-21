// Unit tests for tools/play-billing.js (Google Play Digital Goods API + PaymentRequest).
// Run: node --test tests/play-billing.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const PB = require(path.join(__dirname, "../tools/play-billing.js"));

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    _map: m,
  };
}

function makeMockWin({ details, purchases, ackFn, consumeFn, showResult, showError, fetchFn, hasApi = true, svcError = null } = {}) {
  const calls = { getDetails: [], listPurchases: 0, ack: [], consume: [], payReq: [], complete: [], fetch: [] };
  const service = {
    getDetails: async (skus) => {
      calls.getDetails.push(skus);
      return details || [{ itemId: "pro_lifetime", title: "Pro", price: { currency: "USD", value: "12.00" } }];
    },
    listPurchases: async () => {
      calls.listPurchases++;
      return purchases || [];
    },
    consume: async (tok) => {
      calls.consume.push(tok);
      if (consumeFn) return consumeFn(tok);
    },
  };
  if (ackFn) {
    service.acknowledge = async (tok, type) => {
      calls.ack.push([tok, type]);
      return ackFn(tok, type);
    };
  }
  class MockPaymentRequest {
    constructor(methods, payDetails) {
      calls.payReq.push({ methods, payDetails });
    }
    async show() {
      if (showError) throw showError;
      return {
        details: showResult || { purchaseToken: "tok_buy_123" },
        complete: async (status) => { calls.complete.push(status); },
      };
    }
  }
  const win = {
    PaymentRequest: MockPaymentRequest,
    fetch: async (url, init) => {
      calls.fetch.push({ url, init });
      if (fetchFn) return fetchFn(url, init);
      return { ok: true, status: 200 };
    },
  };
  if (hasApi) {
    win.getDigitalGoodsService = async (method) => {
      assert.equal(method, "https://play.google.com/billing");
      if (svcError) throw svcError;
      return service;
    };
  }
  return { win, calls };
}

test("API missing: getDigitalGoodsService absent returns available=false", async () => {
  const ls = makeStorage();
  const { win } = makeMockWin({ hasApi: false });
  const c = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win, ls });
  const st = await c.init();
  assert.equal(st.available, false);
  assert.equal(st.unlocked, false);
  assert.equal(st.reason, "no_api");
});

test("API error: getDigitalGoodsService rejecting returns available=false", async () => {
  const ls = makeStorage();
  const { win } = makeMockWin({ svcError: new Error("not supported") });
  const c = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win, ls });
  const st = await c.init();
  assert.equal(st.available, false);
  assert.equal(st.reason, "service_error");
});

test("Buy flow: PaymentRequest, client acknowledge fallback, never consumes, persists unlock", async () => {
  const ls = makeStorage();
  const events = [];
  const { win, calls } = makeMockWin({ ackFn: async () => {} });
  const c = PB.createClient({
    tool: "hours-calculator",
    packageName: "ai.atlasoperator.hours",
    win,
    ls,
    onEvent: (t, e) => events.push([t, e]),
  });
  const init = await c.init();
  assert.equal(init.available, true);
  assert.equal(init.unlocked, false);
  assert.match(init.price, /12/);

  const res = await c.buy();
  assert.equal(res.ok, true);
  assert.equal(res.unlocked, true);
  assert.equal(res.purchaseToken, "tok_buy_123");
  assert.equal(res.ackState, "client");
  assert.equal(calls.payReq.length, 1);
  assert.equal(calls.payReq[0].methods[0].supportedMethods, "https://play.google.com/billing");
  assert.equal(calls.payReq[0].methods[0].data.sku, "pro_lifetime");
  assert.deepEqual(calls.ack, [["tok_buy_123", "onetime"]]);
  assert.equal(calls.consume.length, 0, "must never consume non-consumable pro_lifetime");
  assert.deepEqual(calls.complete, ["success"]);
  assert.equal(ls.getItem("atlas_pro_hours-calculator"), "1");
  assert.equal(ls.getItem("atlas_play_token_hours-calculator"), "tok_buy_123");
  assert.ok(events.some(([t]) => t === "play_pro_unlock"));
});

test("Buy flow with backend ackUrl: verifies on backend and fails cleanly if backend rejects", async () => {
  const ls = makeStorage();
  const { win, calls } = makeMockWin({ fetchFn: async () => ({ ok: false, status: 500 }) });
  const c = PB.createClient({
    tool: "area-calculator",
    packageName: "ai.atlasoperator.area",
    ackUrl: "https://example.test/ack",
    win,
    ls,
  });
  await c.init();
  const res = await c.buy();
  assert.equal(res.ok, false);
  assert.equal(res.error, "ack_failed");
  assert.deepEqual(calls.complete, ["fail"]);
  assert.equal(ls.getItem("atlas_pro_area-calculator"), null);
});

test("Buy flow canceled by user (AbortError) does not unlock", async () => {
  const ls = makeStorage();
  const err = new Error("canceled");
  err.name = "AbortError";
  const { win } = makeMockWin({ showError: err });
  const c = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win, ls });
  await c.init();
  const res = await c.buy();
  assert.equal(res.ok, false);
  assert.equal(res.canceled, true);
  assert.equal(ls.getItem("atlas_pro_hours-calculator"), null);
});

test("Restore on reinstall / new device: init() auto-unlocks from listPurchases()", async () => {
  const ls = makeStorage();
  const { win, calls } = makeMockWin({
    purchases: [{ itemId: "pro_lifetime", purchaseToken: "tok_reinstall_999" }],
    ackFn: async () => {},
  });
  const c = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win, ls });
  const st = await c.init();
  assert.equal(st.available, true);
  assert.equal(st.unlocked, true);
  assert.equal(st.restored, true);
  assert.equal(st.purchaseToken, "tok_reinstall_999");
  assert.equal(ls.getItem("atlas_pro_area-calculator"), "1");
  assert.equal(ls.getItem("atlas_play_token_area-calculator"), "tok_reinstall_999");
  assert.deepEqual(calls.ack, [["tok_reinstall_999", "onetime"]]);
});

test("Manual restore(): returns false when no purchase found, true when owned", async () => {
  const ls1 = makeStorage();
  const m1 = makeMockWin({ purchases: [] });
  const c1 = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win: m1.win, ls: ls1 });
  await c1.init();
  const r1 = await c1.restore();
  assert.equal(r1.ok, false);
  assert.equal(r1.unlocked, false);

  const ls2 = makeStorage();
  let owned = [];
  const m2 = makeMockWin();
  const origSvc = await m2.win.getDigitalGoodsService("https://play.google.com/billing");
  origSvc.listPurchases = async () => owned;
  m2.win.getDigitalGoodsService = async () => origSvc;
  const c2 = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win: m2.win, ls: ls2 });
  await c2.init();
  assert.equal(c2.isUnlocked(), false);
  owned = [{ itemId: "pro_lifetime", purchaseToken: "tok_manual_77" }];
  const r2 = await c2.restore();
  assert.equal(r2.ok, true);
  assert.equal(r2.unlocked, true);
  assert.equal(ls2.getItem("atlas_pro_hours-calculator"), "1");
});

test("isTwa detects android-app referrer, ?src=twa, sessionStorage, and rejects normal web", () => {
  assert.equal(PB.isTwa({ referrer: "android-app://ai.atlasoperator.hours" }, { search: "" }, null), true);
  assert.equal(PB.isTwa({ referrer: "" }, { search: "?src=twa" }, null), true);
  assert.equal(PB.isTwa({ referrer: "" }, { search: "" }, { getItem: (k) => (k === "atlas_twa" ? "1" : null) }), true);
  assert.equal(PB.isTwa({ referrer: "https://google.com" }, { search: "" }, { getItem: () => null }), false);
});
