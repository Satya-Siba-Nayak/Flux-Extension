// Background script for Flux Currency Converter

const UPDATE_INTERVAL_MINUTES = 60;
const FETCH_TIMEOUT_MS = 10_000;
const ALARM_NAME = "updateExchangeRateAlarm";
const CURRENCY_CODE_RE = /^[a-z0-9]{2,10}$/;

const DEFAULT_SETTINGS = {
  baseCurrency: "usd",
  targetCurrency: "inr",
  exchangeRate: null,
  enabled: true,
  showBadge: true,
  compactFormat: false,
  disabledDomains: [],
  lastUpdate: null,
  cacheTimestamp: null,
};

// Track the latest forceUpdate request to prevent stale responses or background alarms
// from overwriting newer selections in chrome.storage.local.
let latestRequestId = 0;
let inFlightUserRequests = 0;

function getApiUrls(baseCurrency) {
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${baseCurrency}.json`,
    `https://latest.currency-api.pages.dev/v1/currencies/${baseCurrency}.json`,
  ];
}

function getErrorMessage(err) {
  return err?.message || String(err);
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (!existing || existing.periodInMinutes !== UPDATE_INTERVAL_MINUTES) {
    await chrome.alarms.create(ALARM_NAME, {
      periodInMinutes: UPDATE_INTERVAL_MINUTES,
    });
  }
}

/**
 * Fetches and validates the exchange rate for a given currency pair with per-endpoint timeout.
 * Validates schema inside the failover loop so malformed 200 OK JSON fails over to the next CDN.
 */
async function fetchExchangeRate(baseInput, targetInput) {
  const base = String(baseInput || "").toLowerCase();
  const target = String(targetInput || "").toLowerCase();

  if (!CURRENCY_CODE_RE.test(base) || !CURRENCY_CODE_RE.test(target)) {
    throw new Error(`Invalid currency code: ${base}->${target}`);
  }
  if (base === target) {
    throw new Error("Base and target currencies must differ.");
  }

  const urls = getApiUrls(base);
  let lastError = null;

  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const baseRates = data && typeof data === "object" ? data[base] : null;
      if (
        !baseRates ||
        typeof baseRates !== "object" ||
        !Object.prototype.hasOwnProperty.call(baseRates, target)
      ) {
        throw new Error(`Missing rate for ${base}->${target}`);
      }
      const rate = baseRates[target];
      if (typeof rate !== "number" || !isFinite(rate) || rate <= 0) {
        throw new Error(`Invalid rate value for ${base}->${target}`);
      }
      return { rate, allRates: baseRates, base, target };
    } catch (error) {
      lastError = error;
      console.warn(`Failed to fetch from ${url}:`, getErrorMessage(error));
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(
    lastError ? `All API endpoints failed: ${getErrorMessage(lastError)}` : "All API endpoints failed.",
  );
}

/**
 * Updates exchange rate and persists ONLY when still current (never allowing stale
 * concurrent fetches or background alarms to overwrite newer user selections).
 */
async function updateExchangeRate({
  baseOverride,
  targetOverride,
  requestId,
  isBackgroundRefresh = false,
} = {}) {
  const startRequestId = latestRequestId;
  let base = baseOverride;
  let target = targetOverride;

  if (!base || !target) {
    const settings = await chrome.storage.local.get(["baseCurrency", "targetCurrency"]);
    base = settings.baseCurrency || DEFAULT_SETTINGS.baseCurrency;
    target = settings.targetCurrency || DEFAULT_SETTINGS.targetCurrency;
  }

  const result = await fetchExchangeRate(base, target);

  // Guard before persisting so superseded requests never corrupt chrome.storage.local
  if (requestId !== undefined && requestId !== latestRequestId) {
    return { stale: true };
  }

  if (isBackgroundRefresh) {
    if (latestRequestId !== startRequestId || inFlightUserRequests > 0) {
      return { stale: true };
    }
    const current = await chrome.storage.local.get(["baseCurrency", "targetCurrency"]);
    const currentBase = current.baseCurrency || DEFAULT_SETTINGS.baseCurrency;
    const currentTarget = current.targetCurrency || DEFAULT_SETTINGS.targetCurrency;
    if (currentBase !== result.base || currentTarget !== result.target) {
      return { stale: true };
    }
    // Re-check after async storage read
    if (latestRequestId !== startRequestId || inFlightUserRequests > 0) {
      return { stale: true };
    }
  }

  const now = Date.now();
  const payload = {
    exchangeRate: result.rate,
    ratesCache: result.allRates,
    cachedBase: result.base,
    lastUpdate: now,
    cacheTimestamp: now,
  };

  // Only user-initiated updates write baseCurrency/targetCurrency
  if (!isBackgroundRefresh) {
    payload.baseCurrency = result.base;
    payload.targetCurrency = result.target;
  }

  await chrome.storage.local.set(payload);

  if (requestId !== undefined && requestId !== latestRequestId) {
    return { stale: true };
  }

  return {
    stale: false,
    rate: result.rate,
    lastUpdate: now,
    base: result.base,
    target: result.target,
  };
}

function isValidStoredValue(key, value) {
  switch (key) {
    case "enabled":
    case "showBadge":
    case "compactFormat":
      return typeof value === "boolean";
    case "disabledDomains":
      return Array.isArray(value);
    case "baseCurrency":
    case "targetCurrency":
      return typeof value === "string" && CURRENCY_CODE_RE.test(value.toLowerCase());
    case "exchangeRate":
      return value === null || (typeof value === "number" && isFinite(value) && value > 0);
    case "lastUpdate":
    case "cacheTimestamp":
      return value === null || (typeof value === "number" && isFinite(value) && value > 0);
    default:
      return value !== undefined;
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  (async () => {
    if (details && details.reason === "install") {
      await chrome.storage.local.set({ ...DEFAULT_SETTINGS });
      await ensureAlarm();
      await updateExchangeRate({
        baseOverride: DEFAULT_SETTINGS.baseCurrency,
        targetOverride: DEFAULT_SETTINGS.targetCurrency,
        isBackgroundRefresh: true,
      });
    } else {
      // Preserve valid user settings on updates; backfill only missing or corrupted keys.
      const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
      const repairedDefaults = {};
      for (const [key, defaultValue] of Object.entries(DEFAULT_SETTINGS)) {
        if (
          !Object.prototype.hasOwnProperty.call(existing, key) ||
          !isValidStoredValue(key, existing[key])
        ) {
          repairedDefaults[key] = defaultValue;
        }
      }
      if (Object.keys(repairedDefaults).length > 0) {
        await chrome.storage.local.set(repairedDefaults);
      }
      await ensureAlarm();
      await updateExchangeRate({ isBackgroundRefresh: true });
    }
  })().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm().catch(console.error);
  updateExchangeRate({ isBackgroundRefresh: true }).catch(console.error);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    ensureAlarm().catch(console.error);
    updateExchangeRate({ isBackgroundRefresh: true }).catch(console.error);
  }
});

// Defensively restore alarm on service worker wake (e.g., Chrome disable -> re-enable)
ensureAlarm().catch(console.error);

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request?.action === "getExchangeRate") {
    chrome.storage.local
      .get(["exchangeRate", "lastUpdate", "baseCurrency", "targetCurrency"])
      .then((data) => {
        sendResponse({
          exchangeRate: data.exchangeRate,
          lastUpdate: data.lastUpdate,
          baseCurrency: data.baseCurrency,
          targetCurrency: data.targetCurrency,
        });
      })
      .catch((err) => {
        sendResponse({ status: "error", message: getErrorMessage(err) });
      });
    return true;
  }

  if (request?.action === "forceUpdate") {
    const hasBase = request.baseCurrency !== undefined && request.baseCurrency !== null && request.baseCurrency !== "";
    const hasTarget = request.targetCurrency !== undefined && request.targetCurrency !== null && request.targetCurrency !== "";

    if (hasBase !== hasTarget) {
      sendResponse({
        status: "error",
        message: "Both baseCurrency and targetCurrency are required.",
      });
      return false;
    }

    const base = hasBase ? String(request.baseCurrency).toLowerCase() : null;
    const target = hasTarget ? String(request.targetCurrency).toLowerCase() : null;

    if (base && target) {
      if (!CURRENCY_CODE_RE.test(base) || !CURRENCY_CODE_RE.test(target)) {
        sendResponse({ status: "error", message: `Invalid currency code: ${base}->${target}` });
        return false;
      }
      if (base === target) {
        sendResponse({ status: "error", message: "Base and target currencies must differ." });
        return false;
      }
    }

    const bypassCache = Boolean(request.bypassCache);
    const requestId = ++latestRequestId;
    inFlightUserRequests++;

    (async () => {
      try {
        if (!base || !target) {
          const result = await updateExchangeRate({ requestId });
          if (result.stale || requestId !== latestRequestId) {
            sendResponse({ status: "stale" });
          } else {
            sendResponse({
              status: "updated",
              exchangeRate: result.rate,
              lastUpdate: result.lastUpdate,
              baseCurrency: result.base,
              targetCurrency: result.target,
              fromCache: false,
            });
          }
          return;
        }

        if (!bypassCache) {
          const cache = await chrome.storage.local.get([
            "ratesCache",
            "cachedBase",
            "cacheTimestamp",
            "lastUpdate",
          ]);
          const cachedAt = cache.cacheTimestamp || cache.lastUpdate;
          const age = cachedAt ? Date.now() - cachedAt : Infinity;
          const isFresh =
            Boolean(cachedAt) && age >= 0 && age < UPDATE_INTERVAL_MINUTES * 60 * 1000;

          if (
            cache.cachedBase === base &&
            cache.ratesCache &&
            typeof cache.ratesCache === "object" &&
            isFresh &&
            Object.prototype.hasOwnProperty.call(cache.ratesCache, target)
          ) {
            const cachedRate = cache.ratesCache[target];
            if (typeof cachedRate === "number" && isFinite(cachedRate) && cachedRate > 0) {
              if (requestId !== latestRequestId) {
                sendResponse({ status: "stale" });
                return;
              }

              // Preserve original cachedAt so cache hits never reset the TTL or timestamp.
              await chrome.storage.local.set({
                baseCurrency: base,
                targetCurrency: target,
                exchangeRate: cachedRate,
                lastUpdate: cachedAt,
              });

              if (requestId !== latestRequestId) {
                sendResponse({ status: "stale" });
                return;
              }

              sendResponse({
                status: "updated",
                exchangeRate: cachedRate,
                lastUpdate: cachedAt,
                baseCurrency: base,
                targetCurrency: target,
                fromCache: true,
              });
              return;
            }
          }
        }

        // Cache miss or explicit bypassCache — fetch fresh rates before persisting currencies.
        const result = await updateExchangeRate({
          baseOverride: base,
          targetOverride: target,
          requestId,
        });
        if (result.stale || requestId !== latestRequestId) {
          sendResponse({ status: "stale" });
        } else {
          sendResponse({
            status: "updated",
            exchangeRate: result.rate,
            lastUpdate: result.lastUpdate,
            baseCurrency: result.base,
            targetCurrency: result.target,
            fromCache: false,
          });
        }
      } catch (err) {
        if (requestId !== latestRequestId) {
          sendResponse({ status: "stale" });
        } else {
          console.error("forceUpdate failed:", err);
          sendResponse({ status: "error", message: getErrorMessage(err) });
        }
      } finally {
        inFlightUserRequests = Math.max(0, inFlightUserRequests - 1);
      }
    })();

    return true;
  }

  return false;
});
