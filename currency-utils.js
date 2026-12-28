// Shared currency parsing, formatting, and domain utilities for Flux Currency Converter

(function (root) {
  "use strict";

  // Horizontal whitespace including NBSP and NNBSP (never matches \r or \n)
  const HWS = "[ \\t\\u00A0\\u202F]";

  const MAGNITUDE_WORDS = Object.assign(Object.create(null), {
    hundred: 100,
    thousand: 1_000,
    lakh: 100_000,
    lakhs: 100_000,
    million: 1_000_000,
    crore: 10_000_000,
    crores: 10_000_000,
    billion: 1_000_000_000,
    trillion: 1_000_000_000_000,
    k: 1_000,
    m: 1_000_000,
    mn: 1_000_000,
    b: 1_000_000_000,
    bn: 1_000_000_000,
    t: 1_000_000_000_000,
    tn: 1_000_000_000_000,
    cr: 10_000_000,
    l: 100_000,
  });

  function buildMagnitudeSuffix(includeIndianAbbrs) {
    const fullWords = "trillion|billion|million|thousand|hundred|crores|crore|lakhs|lakh";
    const multiAbbrs = includeIndianAbbrs ? "mn|bn|tn|cr" : "mn|bn|tn";
    const singleAbbrs = includeIndianAbbrs ? "k|m|b|t|l" : "k|m|b|t";
    // Full words and multi-letter abbreviations allow horizontal whitespace only (never newlines).
    // Single-letter abbreviations must attach directly to the digits.
    // Abbreviations reject trailing word chars, '/', or '-<letter>' (blocking "$5t-shirt" while allowing "$10k-$20k").
    return `(?:${HWS}*(${fullWords})\\b|${HWS}*(${multiAbbrs})(?![\\w/]|-[A-Za-z])|(${singleAbbrs})(?![\\w/]|-[A-Za-z]))?`;
  }

  const MAG_DEFAULT = buildMagnitudeSuffix(false);
  const MAG_INR = buildMagnitudeSuffix(true);

  const WESTERN_NUM = "((?:\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+)(?:\\.\\d+)?|\\.\\d+)(?![.,]?\\d)";
  const INR_NUM = "((?:\\d{1,2}(?:,\\d{2})*,\\d{3}(?!\\d)|\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+)(?:\\.\\d+)?|\\.\\d+)(?![.,]?\\d)";
  const CHF_NUM = "((?:\\d{1,3}(?:['\\u2019,]\\d{3})+(?!\\d)|\\d+)(?:[.,]\\d+)?|\\.\\d+)(?![.,]?\\d)";
  const EUR_NUM = "([1-9]\\d{0,2}(?:\\.\\d{3})+(?!\\d)(?:,\\d+)?|[1-9]\\d{0,2}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?|[.,]\\d+)(?![.,]?\\d)";

  const CURRENCIES = {
    usd: {
      symbol: "$",
      locale: "en-US",
      code: "USD",
      explicitSymbol: false,
      regexSource: `(?<!\\w)(?:US\\$${HWS}*|USD${HWS}+|\\$${HWS}*)${WESTERN_NUM}${MAG_DEFAULT}(?!${HWS}*(?:CAD|AUD|SGD|NZD|HKD|MXN|TWD|BRL)\\b)`,
      regexFlags: "gi",
    },
    eur: {
      symbol: "€",
      locale: "de-DE",
      code: "EUR",
      explicitSymbol: false,
      regexSource: `(?<!\\w)(?:€${HWS}*|EUR${HWS}+)${EUR_NUM}${MAG_DEFAULT}|(?<![\\w.,])${EUR_NUM}${MAG_DEFAULT}${HWS}*€`,
      regexFlags: "gi",
    },
    gbp: {
      symbol: "£",
      locale: "en-GB",
      code: "GBP",
      explicitSymbol: false,
      regexSource: `(?<!\\w)(?:£${HWS}*|GBP${HWS}+)${WESTERN_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
    inr: {
      symbol: "₹",
      locale: "en-IN",
      code: "INR",
      explicitSymbol: false,
      regexSource: `(?<!\\w)(?:₹${HWS}*|Rs\\.${HWS}*|(?:INR|Rs)${HWS}+)${INR_NUM}${MAG_INR}`,
      regexFlags: "gi",
    },
    jpy: {
      symbol: "¥",
      locale: "ja-JP",
      code: "JPY",
      explicitSymbol: true,
      regexSource: `(?<!\\w)(?:JP[¥￥]${HWS}*|JPY${HWS}+|[¥￥]${HWS}*)${WESTERN_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
    cad: {
      symbol: "C$",
      locale: "en-CA",
      code: "CAD",
      explicitSymbol: true,
      regexSource: `(?<!\\w)(?:CA?\\$${HWS}*|CAD${HWS}+)${WESTERN_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
    aud: {
      symbol: "A$",
      locale: "en-AU",
      code: "AUD",
      explicitSymbol: true,
      regexSource: `(?<!\\w)(?:AU?\\$${HWS}*|AUD${HWS}+)${WESTERN_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
    chf: {
      symbol: "CHF",
      locale: "de-CH",
      code: "CHF",
      explicitSymbol: false,
      regexSource: `(?<!\\w)CHF${HWS}*${CHF_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
    cny: {
      symbol: "CN¥",
      locale: "zh-CN",
      code: "CNY",
      explicitSymbol: true,
      regexSource: `(?<!\\w)(?:CN[¥￥]${HWS}*|(?:CNY|RMB)${HWS}+)${WESTERN_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
    sgd: {
      symbol: "S$",
      locale: "en-SG",
      code: "SGD",
      explicitSymbol: true,
      regexSource: `(?<!\\w)(?:SG?\\$${HWS}*|SGD${HWS}+)${WESTERN_NUM}${MAG_DEFAULT}`,
      regexFlags: "gi",
    },
  };

  function createCurrencyRegex(currencyCode) {
    const cur = CURRENCIES[currencyCode];
    if (!cur) return null;
    return new RegExp(cur.regexSource, cur.regexFlags);
  }

  /**
   * Extracts { amountStr, magnitudeWord, multiplier } from a regex match array,
   * independent of which alternation branch matched (e.g. prefix vs suffix EUR).
   */
  function extractMatchInfo(match) {
    if (!match) return null;
    let amountStr = null;
    let magnitudeWord = null;

    for (let i = 1; i < match.length; i++) {
      const group = match[i];
      if (group === undefined) continue;
      if (amountStr === null) {
        amountStr = group;
      } else {
        magnitudeWord = group;
        break;
      }
    }

    if (amountStr === null) return null;
    const key = magnitudeWord ? magnitudeWord.toLowerCase() : "";
    const multiplier =
      key && Object.prototype.hasOwnProperty.call(MAGNITUDE_WORDS, key)
        ? MAGNITUDE_WORDS[key]
        : 1;
    return { amountStr, magnitudeWord, multiplier };
  }

  function parseCurrency(amountStr, currencyCode) {
    if (typeof amountStr !== "string" || amountStr.length === 0) return NaN;
    let cleanStr = amountStr.trim();

    if (currencyCode === "eur") {
      const hasDot = cleanStr.includes(".");
      const hasComma = cleanStr.includes(",");

      if (hasDot && hasComma) {
        if (cleanStr.lastIndexOf(",") > cleanStr.lastIndexOf(".")) {
          // European: 1.234,56
          cleanStr = cleanStr.replace(/\./g, "").replace(/,/g, ".");
        } else {
          // English: 1,234.56
          cleanStr = cleanStr.replace(/,/g, "");
        }
      } else if (hasComma) {
        const commaParts = cleanStr.split(",");
        if (
          commaParts.length > 2 ||
          (commaParts[1].length === 3 && /^[1-9]\d{0,2}$/.test(commaParts[0]))
        ) {
          // Thousands separator: 1,234 or 1,000,000
          cleanStr = cleanStr.replace(/,/g, "");
        } else {
          // Decimal separator: 19,99, 1,5, 0,125, 1,2345, 1000,500
          cleanStr = cleanStr.replace(",", ".");
        }
      } else if (hasDot) {
        const dotParts = cleanStr.split(".");
        if (
          dotParts.length > 2 ||
          (dotParts[1].length === 3 && /^[1-9]\d{0,2}$/.test(dotParts[0]))
        ) {
          // Thousands separator: 1.234 or 1.000.000
          cleanStr = cleanStr.replace(/\./g, "");
        }
        // Otherwise treat as decimal separator: 19.99, 0.125, 1.2345, 1000.500
      }
    } else if (currencyCode === "chf") {
      cleanStr = cleanStr.replace(/['\u2019]/g, "");
      const hasDot = cleanStr.includes(".");
      const hasComma = cleanStr.includes(",");
      if (hasComma && hasDot) {
        if (cleanStr.lastIndexOf(",") > cleanStr.lastIndexOf(".")) {
          cleanStr = cleanStr.replace(/\./g, "").replace(/,/g, ".");
        } else {
          cleanStr = cleanStr.replace(/,/g, "");
        }
      } else if (hasComma) {
        const commaParts = cleanStr.split(",");
        if (
          commaParts.length > 2 ||
          (commaParts[1].length === 3 && /^[1-9]\d{0,2}$/.test(commaParts[0]))
        ) {
          cleanStr = cleanStr.replace(/,/g, "");
        } else {
          cleanStr = cleanStr.replace(",", ".");
        }
      }
    } else {
      cleanStr = cleanStr.replace(/,/g, "");
    }

    if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(cleanStr)) {
      return NaN;
    }

    return parseFloat(cleanStr);
  }

  const formatterCache = new Map();

  function getFormatter(currencyCode, useCompact) {
    const cur = CURRENCIES[currencyCode];
    if (!cur) return null;

    const cacheKey = `${currencyCode}:${useCompact ? "compact" : "standard"}`;
    let formatter = formatterCache.get(cacheKey);
    if (!formatter) {
      const options = useCompact
        ? {
            style: "currency",
            currency: cur.code,
            notation: "compact",
            maximumFractionDigits: 2,
          }
        : {
            style: "currency",
            currency: cur.code,
            minimumFractionDigits: cur.code === "JPY" ? 0 : 2,
            maximumFractionDigits: cur.code === "JPY" ? 0 : 2,
          };
      formatter = new Intl.NumberFormat(cur.locale, options);
      formatterCache.set(cacheKey, formatter);
    }
    return formatter;
  }

  function formatCurrencyParts(amount, currencyCode, options = {}) {
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      const fallback = String(amount);
      return {
        formatted: fallback,
        symbol: CURRENCIES[currencyCode]?.symbol || "",
        whole: fallback,
        decimal: "",
        fraction: "",
        hasCompact: false,
      };
    }

    const cur = CURRENCIES[currencyCode];
    if (!cur) {
      const safeFallback = amount === 0 ? 0 : amount;
      const fallback = safeFallback.toFixed(2);
      return {
        formatted: fallback,
        symbol: "",
        whole: fallback,
        decimal: "",
        fraction: "",
        hasCompact: false,
      };
    }

    const roundThreshold = cur.code === "JPY" ? 0.5 : 0.005;
    const safeAmount = amount === 0 || (amount < 0 && Math.abs(amount) < roundThreshold) ? 0 : amount;

    const wantsCompact = Boolean(options.compact) && Math.abs(safeAmount) >= 1000;
    let rawParts = getFormatter(currencyCode, wantsCompact).formatToParts(safeAmount);
    let hasCompact = rawParts.some((p) => p.type === "compact");

    // Fall back to standard formatter when the locale's compact threshold is higher than amount
    // (e.g., JPY 1,000-9,999 or EUR/CHF 1,000-999,999) so grouping and decimals stay accurate.
    if (wantsCompact && !hasCompact) {
      rawParts = getFormatter(currencyCode, false).formatToParts(safeAmount);
      hasCompact = false;
    }

    const parts = rawParts.map((part) => {
      if (part.type === "currency" && cur.explicitSymbol) {
        return { type: part.type, value: cur.symbol };
      }
      return part;
    });

    const formatted = parts.map((p) => p.value).join("");

    let whole = "";
    let decimal = "";
    let fraction = "";

    if (hasCompact) {
      whole = parts
        .filter((p) => p.type !== "currency")
        .map((p) => p.value)
        .join("")
        .trim()
        .replace(/^(-\s+)/, "-");
    } else {
      for (const part of parts) {
        if (
          part.type === "minusSign" ||
          part.type === "integer" ||
          part.type === "group" ||
          part.type === "nan" ||
          part.type === "infinity"
        ) {
          whole += part.value;
        } else if (part.type === "decimal") {
          decimal = part.value;
        } else if (part.type === "fraction") {
          fraction = part.value;
        }
      }
    }

    return {
      formatted,
      symbol: cur.symbol,
      whole,
      decimal,
      fraction,
      hasCompact,
    };
  }

  function formatCurrency(amount, currencyCode, options = {}) {
    return formatCurrencyParts(amount, currencyCode, options).formatted;
  }

  function findPriceMatches(text, currencyCode) {
    const regex = createCurrencyRegex(currencyCode);
    if (!regex || typeof text !== "string" || text.length === 0) return [];

    const matches = [];
    let match;
    while ((match = regex.exec(text)) !== null) {
      const info = extractMatchInfo(match);
      if (!info) continue;
      const baseAmount = parseCurrency(info.amountStr, currencyCode);
      if (!Number.isFinite(baseAmount) || baseAmount <= 0) continue;
      const finalAmount = baseAmount * info.multiplier;
      if (!Number.isFinite(finalAmount) || finalAmount <= 0) continue;
      matches.push({
        index: match.index,
        length: match[0].length,
        rawMatch: match[0],
        amount: finalAmount,
        magnitudeWord: info.magnitudeWord,
      });
    }
    return matches;
  }

  function convertTextString(text, baseCurrency, targetCurrency, exchangeRate, options = {}) {
    if (
      typeof text !== "string" ||
      typeof exchangeRate !== "number" ||
      !Number.isFinite(exchangeRate) ||
      exchangeRate <= 0 ||
      !CURRENCIES[targetCurrency]
    ) {
      return text;
    }

    const matches = findPriceMatches(text, baseCurrency);
    if (matches.length === 0) return text;

    let result = "";
    let lastIndex = 0;
    for (const m of matches) {
      result += text.slice(lastIndex, m.index);
      const converted = m.amount * exchangeRate;
      result += Number.isFinite(converted)
        ? formatCurrency(converted, targetCurrency, options)
        : m.rawMatch;
      lastIndex = m.index + m.length;
    }
    result += text.slice(lastIndex);
    return result;
  }

  const MULTI_TENANT_SUFFIXES = new Set([
    "github.io",
    "pages.dev",
    "vercel.app",
    "netlify.app",
    "web.app",
    "firebaseapp.com",
    "blogspot.com",
    "wordpress.com",
    "herokuapp.com",
    "onrender.com",
  ]);

  const CC_SLDS = new Set([
    "co",
    "com",
    "org",
    "net",
    "gov",
    "edu",
    "ac",
    "ne",
    "or",
    "me",
    "ltd",
    "plc",
  ]);

  function isValidIpv4(host) {
    const octets = host.split(".");
    if (octets.length !== 4) return false;
    return octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255);
  }

  function getRootDomain(hostname) {
    if (typeof hostname !== "string" || !hostname) return "";
    let host = hostname.trim().toLowerCase().replace(/\.+$/, "");
    if (!host) return "";

    // Bracketed IPv6 literal
    if (/^\[.*\]$/.test(host)) {
      return host;
    }

    const colonCount = (host.match(/:/g) || []).length;
    // Raw IPv6 address (2+ colons)
    if (colonCount >= 2) {
      return host;
    }
    // Strip optional :port from hostnames / IPv4
    if (colonCount === 1) {
      host = host.slice(0, host.indexOf(":"));
    }

    if (isValidIpv4(host)) {
      return host;
    }

    const parts = host.split(".").filter(Boolean);
    if (parts.length <= 2) return parts.join(".");

    const lastTwo = parts.slice(-2).join(".");
    if (MULTI_TENANT_SUFFIXES.has(lastTwo)) {
      return parts.slice(-3).join(".");
    }

    const tld = parts[parts.length - 1];
    const sld = parts[parts.length - 2];
    if (tld.length === 2 && CC_SLDS.has(sld)) {
      return parts.slice(-3).join(".");
    }

    return lastTwo;
  }

  function isSupportedWebUrl(urlString) {
    if (typeof urlString !== "string" || !urlString) return false;
    try {
      const url = new URL(urlString);
      return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
    } catch {
      return false;
    }
  }

  const FluxUtils = {
    MAGNITUDE_WORDS,
    CURRENCIES,
    createCurrencyRegex,
    extractMatchInfo,
    parseCurrency,
    formatCurrency,
    formatCurrencyParts,
    findPriceMatches,
    convertTextString,
    getRootDomain,
    isSupportedWebUrl,
  };

  root.FluxUtils = FluxUtils;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = FluxUtils;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
