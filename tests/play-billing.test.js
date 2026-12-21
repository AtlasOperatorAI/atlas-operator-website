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
    removeItem: (k) => m.delete(k),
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

test("Buy flow: PaymentRequest, backend acknowledge via default ack URL, never consumes, persists unlock", async () => {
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
  assert.equal(res.ackState, "backend");
  assert.equal(calls.fetch.length, 1);
  assert.equal(calls.fetch[0].url, PB.DEFAULT_ACK_URL);
  assert.deepEqual(JSON.parse(calls.fetch[0].init.body), { packageName: "ai.atlasoperator.hours", productId: "pro_lifetime", purchaseToken: "tok_buy_123" });
  assert.equal(calls.payReq.length, 1);
  assert.equal(calls.payReq[0].methods[0].supportedMethods, "https://play.google.com/billing");
  assert.equal(calls.payReq[0].methods[0].data.sku, "pro_lifetime");
  assert.deepEqual(calls.ack, [], "client acknowledge() is not used when the backend is reachable");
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
  assert.notEqual(ls.getItem("atlas_pro_area-calculator"), "1");
  assert.equal(ls.getItem("atlas_play_pending_area-calculator"), "tok_buy_123", "5xx keeps the token pending for retry");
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
  assert.notEqual(ls.getItem("atlas_pro_hours-calculator"), "1");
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
  assert.equal(calls.fetch.length, 1, "restore acknowledges through the backend");
  assert.equal(st.ackState, "backend");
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

// ---- QG r1 fixes 1-4 ----
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const resp = (status) => ({ ok: status >= 200 && status < 300, status });

test("Fix 1 (A2): PaymentResponse without a purchase token does not unlock", async () => {
  const ls = makeStorage();
  const { win, calls } = makeMockWin({ showResult: {} });
  const c = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win, ls, retryDelayMs: 1 });
  await c.init();
  const res = await c.buy();
  assert.equal(res.ok, false);
  assert.equal(res.error, "ack_failed");
  assert.notEqual(ls.getItem("atlas_pro_hours-calculator"), "1");
  assert.equal(c.isUnlocked(), false);
  assert.deepEqual(calls.complete, ["fail"]);
  assert.equal(calls.fetch.length, 0, "nothing to acknowledge without a token");
});

test("Fix 1 (A1): no ack URL and no client acknowledge() fails closed (no_ack_url), no unlock", async () => {
  const ls = makeStorage();
  const { win } = makeMockWin();
  delete win.fetch;
  const c = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win, ls, retryDelayMs: 1 });
  await c.init();
  const res = await c.buy();
  assert.equal(res.ok, false);
  assert.notEqual(ls.getItem("atlas_pro_area-calculator"), "1");
});

test("Fix 1 (A1): stale /t.js (no window.ATLAS_PLAY_ACK_URL) still acknowledges at the default backend URL", async () => {
  const ls = makeStorage();
  const { win, calls } = makeMockWin();
  const c = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win, ls });
  await c.init();
  const res = await c.buy();
  assert.equal(res.ok, true);
  assert.equal(calls.fetch[0].url, "https://atlas-analytics-production-f29e.up.railway.app/play/ack");
});

test("Fix 2 (A3): restore on load with backend 402 or 404 stays locked and clears the saved unlock", async () => {
  for (const status of [402, 404]) {
    const ls = makeStorage();
    ls.setItem("atlas_pro_hours-calculator", "1");
    const { win } = makeMockWin({ purchases: [{ itemId: "pro_lifetime", purchaseToken: "tok_canceled_1" }], fetchFn: async () => resp(status) });
    const c = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win, ls, retryDelayMs: 1 });
    const st = await c.init();
    assert.equal(st.unlocked, false, "status " + status);
    assert.equal(st.ackState, "backend_rejected");
    assert.equal(c.isUnlocked(), false);
    assert.notEqual(ls.getItem("atlas_pro_hours-calculator"), "1");
    assert.equal(ls.getItem("atlas_play_pending_hours-calculator"), null, "rejected purchases are not retried");
  }
});

test("Fix 2 (A3): restore on load with backend 5xx grants a Play-owned purchase but marks ack pending", async () => {
  const ls = makeStorage();
  const { win } = makeMockWin({ purchases: [{ itemId: "pro_lifetime", purchaseToken: "tok_owned_5xx" }], fetchFn: async () => resp(503) });
  const c = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win, ls, retryDelayMs: 60000 });
  const st = await c.init();
  assert.equal(st.unlocked, true);
  assert.equal(st.ackPending, true);
  assert.equal(ls.getItem("atlas_play_pending_area-calculator"), "tok_owned_5xx");
});

test("Fix 3 (A5): failed buy ack (network error / 5xx / 429 / 503) stores pending; retry on next launch acks, grants and clears it", async () => {
  const failures = [async () => { throw new Error("offline"); }, async () => resp(500), async () => resp(429), async () => resp(503)];
  for (const fetchFn of failures) {
    const ls = makeStorage();
    const m1 = makeMockWin({ fetchFn });
    const c1 = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win: m1.win, ls, retryDelayMs: 60000 });
    await c1.init();
    const r = await c1.buy();
    assert.equal(r.ok, false);
    assert.equal(ls.getItem("atlas_play_pending_hours-calculator"), "tok_buy_123");
    assert.notEqual(ls.getItem("atlas_pro_hours-calculator"), "1");
    // next launch: Play lists the purchase, backend is healthy
    const changes = [];
    const m2 = makeMockWin({ purchases: [{ itemId: "pro_lifetime", purchaseToken: "tok_buy_123" }] });
    const c2 = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win: m2.win, ls, retryDelayMs: 1, onChange: (u) => changes.push(u) });
    const st = await c2.init();
    assert.equal(st.unlocked, true);
    assert.equal(ls.getItem("atlas_play_pending_hours-calculator"), null, "pending cleared once acked");
    assert.equal(ls.getItem("atlas_pro_hours-calculator"), "1");
  }
});

test("Fix 3 (A5): pending retry after a failed buy succeeds in the same launch and unlocks via onChange", async () => {
  const ls = makeStorage();
  let n = 0;
  const { win } = makeMockWin({ fetchFn: async () => { n++; return n === 1 ? resp(502) : resp(200); } });
  const changes = [];
  const c = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win, ls, retryDelayMs: 5, onChange: (u) => changes.push(u) });
  await c.init();
  const r = await c.buy();
  assert.equal(r.ok, false);
  await tick(60);
  assert.deepEqual(changes, [true]);
  assert.equal(c.isUnlocked(), true);
  assert.equal(ls.getItem("atlas_play_pending_area-calculator"), null);
});

test("Fix 3 (A5): at most 3 retry tries per launch", async () => {
  const ls = makeStorage();
  ls.setItem("atlas_play_pending_hours-calculator", "tok_pending_1");
  let calls = 0;
  const m = makeMockWin({ fetchFn: async () => { calls++; return resp(500); } });
  const orig = await m.win.getDigitalGoodsService("https://play.google.com/billing");
  orig.listPurchases = async () => { throw new Error("play unavailable"); };
  m.win.getDigitalGoodsService = async () => orig;
  const c = PB.createClient({ tool: "hours-calculator", packageName: "ai.atlasoperator.hours", win: m.win, ls, retryDelayMs: 2 });
  await c.init();
  await tick(80);
  assert.equal(calls, 3);
  assert.equal(ls.getItem("atlas_play_pending_hours-calculator"), "tok_pending_1", "still pending for the next launch");
});

test("Fix 4 (A4): refund — Play list loads without pro_lifetime clears the saved unlock; list failure keeps it", async () => {
  const ls = makeStorage();
  ls.setItem("atlas_pro_area-calculator", "1");
  ls.setItem("atlas_play_token_area-calculator", "tok_refunded");
  const m = makeMockWin({ purchases: [] });
  const c = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win: m.win, ls });
  const st = await c.init();
  assert.equal(st.unlocked, false);
  assert.notEqual(ls.getItem("atlas_pro_area-calculator"), "1");
  assert.equal(ls.getItem("atlas_play_token_area-calculator"), null);

  const ls2 = makeStorage();
  ls2.setItem("atlas_pro_area-calculator", "1");
  const m2 = makeMockWin();
  const svc = await m2.win.getDigitalGoodsService("https://play.google.com/billing");
  svc.listPurchases = async () => { throw new Error("offline"); };
  m2.win.getDigitalGoodsService = async () => svc;
  const c2 = PB.createClient({ tool: "area-calculator", packageName: "ai.atlasoperator.area", win: m2.win, ls: ls2 });
  const st2 = await c2.init();
  assert.equal(st2.unlocked, true, "kept when the list fails to load");
  assert.equal(ls2.getItem("atlas_pro_area-calculator"), "1");
});
