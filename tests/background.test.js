/**
 * Tests for Flux Extension background service worker logic.
 *
 * Runs background.js inside Node's vm module with mocked chrome.* APIs and fetch.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const BACKGROUND_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "background.js"),
  "utf8",
);

function createHarness({ initialStorage = {}, fetchImpl } = {}) {
  const storage = { ...initialStorage };
  const alarms = new Map();
  let installedListener = null;
  let startupListener = null;
  let alarmListener = null;
  let messageListener = null;

  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (keys === null || keys === undefined) return { ...storage };
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) {
            if (Object.prototype.hasOwnProperty.call(storage, key)) {
              out[key] = storage[key];
            }
          }
          return out;
        },
        async set(obj) {
          Object.assign(storage, obj);
        },
      },
    },
    alarms: {
      async get(name) {
        return alarms.get(name);
      },
      async create(name, info) {
        alarms.set(name, { name, ...info });
      },
      onAlarm: {
        addListener(fn) {
          alarmListener = fn;
        },
      },
    },
    runtime: {
      onInstalled: {
        addListener(fn) {
          installedListener = fn;
        },
      },
      onStartup: {
        addListener(fn) {
          startupListener = fn;
        },
      },
      onMessage: {
        addListener(fn) {
          messageListener = fn;
        },
      },
    },
  };

  const quietConsole = { log() {}, warn() {}, error() {} };

  const sandbox = {
    chrome,
    fetch: fetchImpl || (async () => ({ ok: false, status: 500 })),
    console: quietConsole,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    Object,
    String,
    Boolean,
    Number,
    Array,
    Math,
    isFinite,
    Error,
  };

  vm.runInNewContext(BACKGROUND_SOURCE, sandbox, { filename: "background.js" });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

  const sendMessage = (request) =>
    new Promise((resolve) => {
      let responded = false;
      const keepOpen = messageListener(request, {}, (resp) => {
        responded = true;
        resolve(resp);
      });
      if (!keepOpen && !responded) resolve(undefined);
    });

  return {
    storage,
    alarms,
    flush,
    sendMessage,
    triggerInstalled: (details) => installedListener(details),
    triggerStartup: () => startupListener(),
    triggerAlarm: (alarm) => alarmListener && alarmListener(alarm),
  };
}

function mockRateResponse(base, rates) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { [base]: rates };
    },
  };
}

describe("background.js onInstalled, onStartup, and onAlarm", () => {
  it("sets defaults, creates alarm, and fetches rate on fresh install", async () => {
    const h = createHarness({
      fetchImpl: async () => mockRateResponse("usd", { inr: 90.5, eur: 0.92 }),
    });

    h.triggerInstalled({ reason: "install" });
    await h.flush();

    assert.equal(h.storage.baseCurrency, "usd");
    assert.equal(h.storage.targetCurrency, "inr");
    assert.equal(h.storage.exchangeRate, 90.5);
    assert.equal(h.storage.enabled, true);
    assert.equal(h.storage.showBadge, true);
    assert.equal(h.storage.compactFormat, false);
    assert.deepEqual(Array.from(h.storage.disabledDomains), []);
    assert.ok(h.alarms.has("updateExchangeRateAlarm"));
  });

  it("still persists defaults and alarm when fresh install occurs offline", async () => {
    const h = createHarness({
      fetchImpl: async () => {
        throw new Error("Offline");
      },
    });

    h.triggerInstalled({ reason: "install" });
    await h.flush();

    assert.equal(h.storage.baseCurrency, "usd");
    assert.equal(h.storage.targetCurrency, "inr");
    assert.equal(h.storage.exchangeRate, null);
    assert.ok(h.alarms.has("updateExchangeRateAlarm"));
  });

  it("preserves user settings and heals corrupted keys on extension update", async () => {
    const h = createHarness({
      initialStorage: {
        baseCurrency: "eur",
        targetCurrency: "jpy",
        exchangeRate: 162.1,
        enabled: false,
        showBadge: "not-a-boolean",
        disabledDomains: ["amazon.com", "github.com"],
        theme: "light",
      },
      fetchImpl: async (url) => {
        assert.ok(url.includes("/eur.json"));
        return mockRateResponse("eur", { jpy: 164.25, usd: 1.09 });
      },
    });

    h.triggerInstalled({ reason: "update" });
    await h.flush();

    assert.equal(h.storage.baseCurrency, "eur");
    assert.equal(h.storage.targetCurrency, "jpy");
    assert.equal(h.storage.exchangeRate, 164.25);
    assert.equal(h.storage.enabled, false);
    assert.equal(h.storage.showBadge, true);
    assert.equal(h.storage.compactFormat, false);
    assert.deepEqual(h.storage.disabledDomains, ["amazon.com", "github.com"]);
    assert.equal(h.storage.theme, "light");
  });

  it("refreshes on matching alarm and startup, ignores unrelated alarms", async () => {
    let calls = 0;
    const h = createHarness({
      initialStorage: { baseCurrency: "usd", targetCurrency: "inr", exchangeRate: 88.0 },
      fetchImpl: async () => {
        calls++;
        return mockRateResponse("usd", { inr: 90.0 + calls });
      },
    });

    h.triggerAlarm({ name: "otherAlarm" });
    await h.flush();
    assert.equal(calls, 0);

    h.triggerAlarm({ name: "updateExchangeRateAlarm" });
    await h.flush();
    assert.equal(calls, 1);
    assert.equal(h.storage.exchangeRate, 91.0);

    h.triggerStartup();
    await h.flush();
    assert.equal(calls, 2);
    assert.equal(h.storage.exchangeRate, 92.0);
  });
});

describe("background.js failover, validation, and concurrency", () => {
  it("fails over when primary CDN returns HTTP error OR malformed 200 OK JSON", async () => {
    const calls = [];
    const h = createHarness({
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.includes("cdn.jsdelivr.net")) {
          return { ok: true, status: 200, async json() { return { wrong: {} }; } };
        }
        return mockRateResponse("usd", { inr: 89.75 });
      },
    });

    const resp = await h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "usd",
      targetCurrency: "inr",
      bypassCache: true,
    });

    assert.equal(calls.length, 2);
    assert.equal(resp.status, "updated");
    assert.equal(resp.exchangeRate, 89.75);
  });

  it("uses fresh cache when bypassCache is false, preserves cacheTimestamp, and refreshes on expired/future TTL", async () => {
    const originalTime = Date.now() - 5 * 60 * 1000;
    let fetchCount = 0;
    const h = createHarness({
      initialStorage: {
        baseCurrency: "usd",
        targetCurrency: "inr",
        exchangeRate: 90.0,
        cachedBase: "usd",
        ratesCache: { inr: 90.0, eur: 0.91 },
        lastUpdate: originalTime,
        cacheTimestamp: originalTime,
      },
      fetchImpl: async () => {
        fetchCount++;
        return mockRateResponse("usd", { inr: 91.2, eur: 0.92 });
      },
    });

    const cached = await h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "usd",
      targetCurrency: "eur",
      bypassCache: false,
    });
    assert.equal(fetchCount, 0);
    assert.equal(cached.fromCache, true);
    assert.equal(h.storage.lastUpdate, originalTime);
    assert.equal(h.storage.cacheTimestamp, originalTime);

    // Future clock-skew timestamp must NOT be treated as fresh forever
    h.storage.cacheTimestamp = Date.now() + 60 * 60 * 1000;
    const skewed = await h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "usd",
      targetCurrency: "eur",
      bypassCache: false,
    });
    assert.equal(fetchCount, 1);
    assert.equal(skewed.fromCache, false);

    // Expired timestamp triggers refresh
    h.storage.cacheTimestamp = Date.now() - 61 * 60 * 1000;
    const expired = await h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "usd",
      targetCurrency: "inr",
      bypassCache: false,
    });
    assert.equal(fetchCount, 2);
    assert.equal(expired.fromCache, false);
  });

  it("rejects partial payloads, invalid codes, and identical base/target currencies", async () => {
    const h = createHarness();
    assert.equal((await h.sendMessage({ action: "forceUpdate", baseCurrency: "usd" })).status, "error");
    assert.equal((await h.sendMessage({ action: "forceUpdate", baseCurrency: "bad!", targetCurrency: "inr" })).status, "error");
    assert.equal((await h.sendMessage({ action: "forceUpdate", baseCurrency: "usd", targetCurrency: "usd" })).status, "error");
  });

  it("supports getExchangeRate and returns undefined for unrecognized actions", async () => {
    const h = createHarness({
      initialStorage: {
        baseCurrency: "usd",
        targetCurrency: "inr",
        exchangeRate: 89.0,
        lastUpdate: 12345,
      },
    });
    const info = await h.sendMessage({ action: "getExchangeRate" });
    assert.equal(info.exchangeRate, 89.0);
    assert.equal(info.lastUpdate, 12345);
    assert.equal(await h.sendMessage({ action: "unknownAction" }), undefined);
  });

  it("does NOT overwrite chrome.storage.local when a stale concurrent forceUpdate finishes last", async () => {
    const resolvers = [];
    const h = createHarness({
      fetchImpl: () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    });

    const p1 = h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "usd",
      targetCurrency: "inr",
      bypassCache: true,
    });
    const p2 = h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "usd",
      targetCurrency: "eur",
      bypassCache: true,
    });

    resolvers[1](mockRateResponse("usd", { eur: 0.93 }));
    const r2 = await p2;
    resolvers[0](mockRateResponse("usd", { inr: 88.5 }));
    const r1 = await p1;

    assert.equal(r2.status, "updated");
    assert.equal(r1.status, "stale");
    assert.equal(h.storage.targetCurrency, "eur");
    assert.equal(h.storage.exchangeRate, 0.93);
  });

  it("does NOT allow an in-flight background alarm fetch to overwrite a newer user currency switch", async () => {
    const resolvers = [];
    const h = createHarness({
      initialStorage: { baseCurrency: "usd", targetCurrency: "inr", exchangeRate: 88.0 },
      fetchImpl: () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    });

    h.triggerAlarm({ name: "updateExchangeRateAlarm" });
    await h.flush();

    const userPromise = h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "gbp",
      targetCurrency: "jpy",
      bypassCache: true,
    });
    await h.flush();

    resolvers[1](mockRateResponse("gbp", { jpy: 195.0 }));
    const userResp = await userPromise;
    resolvers[0](mockRateResponse("usd", { inr: 85.0 }));
    await h.flush();

    assert.equal(userResp.status, "updated");
    assert.equal(h.storage.baseCurrency, "gbp");
    assert.equal(h.storage.targetCurrency, "jpy");
    assert.equal(h.storage.exchangeRate, 195.0);
  });

  it("does not overwrite persisted currencies when fetch fails", async () => {
    const h = createHarness({
      initialStorage: { baseCurrency: "usd", targetCurrency: "inr", exchangeRate: 90.0 },
      fetchImpl: async () => {
        throw new Error("Network offline");
      },
    });

    const resp = await h.sendMessage({
      action: "forceUpdate",
      baseCurrency: "gbp",
      targetCurrency: "jpy",
      bypassCache: true,
    });

    assert.equal(resp.status, "error");
    assert.equal(h.storage.baseCurrency, "usd");
    assert.equal(h.storage.targetCurrency, "inr");
    assert.equal(h.storage.exchangeRate, 90.0);
  });
});
