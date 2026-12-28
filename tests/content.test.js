/**
 * Comprehensive tests for Flux Extension shared currency, formatting, and domain utilities.
 *
 * Runs with Node's built-in test runner:  npm test
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const FluxUtils = require("../currency-utils.js");

const {
  MAGNITUDE_WORDS,
  CURRENCIES,
  createCurrencyRegex,
  extractMatchInfo,
  parseCurrency,
  findPriceMatches,
  convertTextString,
  formatCurrency,
  formatCurrencyParts,
  getRootDomain,
  isSupportedWebUrl,
} = FluxUtils;

function extractAmount(text, currencyCode) {
  const matches = findPriceMatches(text, currencyCode);
  return matches.length > 0 ? matches[0].amount : null;
}

// ═══════════════════════════════════════════════════════════════════
// Magnitude words & prototype safety
// ═══════════════════════════════════════════════════════════════════

describe("MAGNITUDE_WORDS and extractMatchInfo", () => {
  it("contains all expected magnitude words and abbreviations with correct multipliers", () => {
    const expected = {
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
    };
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(MAGNITUDE_WORDS[key], value, `Mismatch for ${key}`);
    }
  });

  it("extractMatchInfo ignores prototype keys like constructor and __proto__", () => {
    assert.equal(extractMatchInfo(null), null);
    assert.equal(extractMatchInfo(["$10", "10", "constructor"]).multiplier, 1);
    assert.equal(extractMatchInfo(["$10", "10", "__proto__"]).multiplier, 1);
    assert.equal(extractMatchInfo(["$10", undefined, "10", "million"]).multiplier, 1_000_000);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Direct parseCurrency tests
// ═══════════════════════════════════════════════════════════════════

describe("parseCurrency direct behavior", () => {
  it("rejects empty, non-string, and trailing-junk inputs", () => {
    assert.ok(Number.isNaN(parseCurrency("", "usd")));
    assert.ok(Number.isNaN(parseCurrency(null, "usd")));
    assert.ok(Number.isNaN(parseCurrency("12abc", "usd")));
  });

  it("handles EUR edge cases (3+ decimals, leading zeros, 4-digit integer prefix)", () => {
    assert.equal(parseCurrency("19.99", "eur"), 19.99);
    assert.equal(parseCurrency("19,99", "eur"), 19.99);
    assert.equal(parseCurrency("1.234,56", "eur"), 1234.56);
    assert.equal(parseCurrency("1,234.56", "eur"), 1234.56);
    assert.equal(parseCurrency("1.234", "eur"), 1234);
    assert.equal(parseCurrency("1,234", "eur"), 1234);
    assert.equal(parseCurrency("0.125", "eur"), 0.125);
    assert.equal(parseCurrency("0,125", "eur"), 0.125);
    assert.equal(parseCurrency("1.2345", "eur"), 1.2345);
    assert.equal(parseCurrency("1,2345", "eur"), 1.2345);
    assert.equal(parseCurrency("1000.500", "eur"), 1000.5);
    assert.equal(parseCurrency("1000,500", "eur"), 1000.5);
  });

  it("handles Swiss apostrophe, typographic apostrophe, and comma decimals", () => {
    assert.equal(parseCurrency("1'234.56", "chf"), 1234.56);
    assert.equal(parseCurrency("1\u2019234.56", "chf"), 1234.56);
    assert.equal(parseCurrency("1'234,56", "chf"), 1234.56);
    assert.equal(parseCurrency("1,234.56", "chf"), 1234.56);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Per-currency parsing with magnitude words & swarm regressions
// ═══════════════════════════════════════════════════════════════════

describe("USD parsing and lookbehind regressions", () => {
  it("matches magnitude words and abbreviations", () => {
    assert.equal(extractAmount("$4 hundred", "usd"), 400);
    assert.equal(extractAmount("$100 thousand", "usd"), 100_000);
    assert.equal(extractAmount("$4 million", "usd"), 4_000_000);
    assert.equal(extractAmount("$2.5 billion", "usd"), 2_500_000_000);
    assert.equal(extractAmount("$1.2 trillion", "usd"), 1_200_000_000_000);
    assert.equal(extractAmount("$5m", "usd"), 5_000_000);
    assert.equal(extractAmount("$3bn", "usd"), 3_000_000_000);
    assert.equal(extractAmount("$10k", "usd"), 10_000);
    assert.equal(extractAmount("$2t", "usd"), 2_000_000_000_000);
    assert.equal(extractAmount("$2 tn", "usd"), 2_000_000_000_000);
    assert.equal(extractAmount("$4 mn", "usd"), 4_000_000);
    assert.equal(extractAmount("$4 Million", "usd"), 4_000_000);
    assert.equal(extractAmount("$4 BILLION", "usd"), 4_000_000_000);
  });

  it("matches plain amounts, leading decimals, US$/USD, and NBSP", () => {
    assert.equal(extractAmount("$4", "usd"), 4);
    assert.equal(extractAmount("$ 50", "usd"), 50);
    assert.equal(extractAmount("$0.50", "usd"), 0.5);
    assert.equal(extractAmount("$.99", "usd"), 0.99);
    assert.equal(extractAmount("$1000", "usd"), 1000);
    assert.equal(extractAmount("$1,234,567.89", "usd"), 1_234_567.89);
    assert.equal(extractAmount("US$50", "usd"), 50);
    assert.equal(extractAmount("USD 50", "usd"), 50);
    assert.equal(extractAmount("USD\u00A050", "usd"), 50);
    assert.equal(extractAmount("$4\u00A0million", "usd"), 4_000_000);
    assert.equal(extractAmount("($50)", "usd"), 50);
  });

  it("rejects $0, non-USD prefixes, trailing currency codes, and identifier fragments", () => {
    assert.equal(extractAmount("$0", "usd"), null);
    assert.equal(extractAmount("$0.00", "usd"), null);
    for (const sample of [
      "C$100", "CA$100", "A$100", "AU$100", "S$100", "SG$100",
      "HK$50", "NZ$50", "NT$50", "R$50", "MX$50",
      "$100 CAD", "$100 AUD", "$100 SGD",
      "price_usd 50", "foo_$50", "item1$50", "$1.2.3", "$1,2345",
      "$,", "the millions of people", "million dollar question",
    ]) {
      assert.equal(extractAmount(sample, "usd"), null, `USD should reject ${sample}`);
    }
  });
});

describe("Magnitude false positives and price ranges", () => {
  it("does not treat spaced single-letter words or non-INR CR/L as magnitudes", () => {
    assert.equal(extractAmount("I paid $50 t-shirt", "usd"), 50);
    assert.equal(extractAmount("$100 l of water", "usd"), 100);
    assert.equal(extractAmount("$5 b/w them", "usd"), 5);
    assert.equal(extractAmount("$10\nM", "usd"), 10);
    assert.equal(extractAmount("₹499 L", "inr"), 499);
    assert.equal(extractAmount("₹499 M", "inr"), 499);
    assert.equal(extractAmount("$50 CR", "usd"), 50);
    assert.equal(extractAmount("£20 CR", "gbp"), 20);
    assert.equal(extractAmount("$5L", "usd"), 5);
    assert.equal(extractAmount("€5L", "eur"), 5);
  });

  it("handles clothing sizes without multiplying", () => {
    const matches = findPriceMatches("Sizes: $20 M / $25 L", "usd");
    assert.equal(matches.length, 2);
    assert.equal(matches[0].amount, 20);
    assert.equal(matches[1].amount, 25);
  });

  it("blocks '-<letter>', '/', and trailing word chars while allowing price ranges", () => {
    assert.equal(extractAmount("$5t-shirt", "usd"), 5);
    assert.equal(extractAmount("$5m/month", "usd"), 5);
    assert.equal(extractAmount("$4billions", "usd"), 4);

    const range = findPriceMatches("$10k-$20k", "usd");
    assert.equal(range.length, 2);
    assert.equal(range[0].amount, 10_000);
    assert.equal(range[1].amount, 20_000);

    const mRange = findPriceMatches("$1m-$2m", "usd");
    assert.equal(mRange.length, 2);
    assert.equal(mRange[0].amount, 1_000_000);
    assert.equal(mRange[1].amount, 2_000_000);
  });

  it("preserves trailing sentence punctuation", () => {
    assert.equal(findPriceMatches("Buy for $10. Next", "usd")[0].rawMatch, "$10");
    assert.equal(findPriceMatches("Total $10, and $20", "usd")[0].rawMatch, "$10");
    assert.equal(findPriceMatches("$5.99.", "usd")[0].rawMatch, "$5.99");
  });
});

describe("EUR parsing (dot, comma, mixed, prefix, suffix, NBSP, 3+ decimals)", () => {
  it("parses valid dot, comma, mixed, prefix, suffix, and NBSP amounts", () => {
    assert.equal(extractAmount("€19.99", "eur"), 19.99);
    assert.equal(extractAmount("€19,99", "eur"), 19.99);
    assert.equal(extractAmount("€1.234,56", "eur"), 1234.56);
    assert.equal(extractAmount("€1,234.56", "eur"), 1234.56);
    assert.equal(extractAmount("€0.125", "eur"), 0.125);
    assert.equal(extractAmount("€0,125", "eur"), 0.125);
    assert.equal(extractAmount("€1.2345", "eur"), 1.2345);
    assert.equal(extractAmount("€1000.500", "eur"), 1000.5);
    assert.equal(extractAmount("€.99", "eur"), 0.99);
    assert.equal(extractAmount("19,99 €", "eur"), 19.99);
    assert.equal(extractAmount("19,99\u00A0€", "eur"), 19.99);
    assert.equal(extractAmount("1.2345 €", "eur"), 1.2345);
    assert.equal(extractAmount("4 million €", "eur"), 4_000_000);
    assert.equal(extractAmount("€1,5 billion", "eur"), 1_500_000_000);
    assert.equal(extractAmount("EUR 50", "eur"), 50);
    assert.equal(extractAmount("EUR\u00A050", "eur"), 50);
  });

  it("rejects identifier/URL-embedded EUR tokens", () => {
    assert.equal(extractAmount("https://example.com/eur50/item", "eur"), null);
    assert.equal(extractAmount("abc€50", "eur"), null);
    assert.equal(extractAmount("abc50 €", "eur"), null);
    assert.equal(extractAmount("€1.2.3", "eur"), null);
  });
});

describe("Other currencies parsing", () => {
  it("GBP", () => {
    assert.equal(extractAmount("£2.5 billion", "gbp"), 2_500_000_000);
    assert.equal(extractAmount("£.50", "gbp"), 0.5);
    assert.equal(extractAmount("GBP 50", "gbp"), 50);
    assert.equal(extractAmount("£10k", "gbp"), 10_000);
  });

  it("INR (including Indian grouping, Rs.500, cr, and L)", () => {
    assert.equal(extractAmount("₹1,23,456.78", "inr"), 123_456.78);
    assert.equal(extractAmount("₹1,23,456", "inr"), 123_456);
    assert.equal(extractAmount("₹50 lakh", "inr"), 5_000_000);
    assert.equal(extractAmount("₹5 cr", "inr"), 50_000_000);
    assert.equal(extractAmount("₹5L", "inr"), 500_000);
    assert.equal(extractAmount("Rs.500", "inr"), 500);
    assert.equal(extractAmount("Rs.\u00A0500", "inr"), 500);
    assert.equal(extractAmount("Rs 1,250", "inr"), 1250);
    assert.equal(extractAmount("INR 999", "inr"), 999);
    assert.equal(extractAmount("abc₹500", "inr"), null);
  });

  it("JPY and CNY (including fullwidth yen ￥)", () => {
    assert.equal(extractAmount("¥100 million", "jpy"), 100_000_000);
    assert.equal(extractAmount("￥1,000", "jpy"), 1000);
    assert.equal(extractAmount("JP¥1,000", "jpy"), 1000);
    assert.equal(extractAmount("JP￥1,000", "jpy"), 1000);
    assert.equal(extractAmount("JPY 500", "jpy"), 500);
    assert.equal(extractAmount("CN¥100", "jpy"), null);
    assert.equal(extractAmount("CN￥100", "jpy"), null);

    assert.equal(extractAmount("CN¥10 billion", "cny"), 10_000_000_000);
    assert.equal(extractAmount("CN￥100", "cny"), 100);
    assert.equal(extractAmount("RMB 5 million", "cny"), 5_000_000);
    assert.equal(extractAmount("CNY 100", "cny"), 100);
  });

  it("CAD, AUD, CHF (incl. NBSP & typographic apostrophe), SGD", () => {
    assert.equal(extractAmount("C$4 million", "cad"), 4_000_000);
    assert.equal(extractAmount("CA$50", "cad"), 50);
    assert.equal(extractAmount("CAD 100 thousand", "cad"), 100_000);

    assert.equal(extractAmount("A$2 billion", "aud"), 2_000_000_000);
    assert.equal(extractAmount("AU$50", "aud"), 50);

    assert.equal(extractAmount("CHF 1'234.56", "chf"), 1234.56);
    assert.equal(extractAmount("CHF\u00A01\u2019234.56", "chf"), 1234.56);
    assert.equal(extractAmount("CHF 4 million", "chf"), 4_000_000);

    assert.equal(extractAmount("S$3 million", "sgd"), 3_000_000);
    assert.equal(extractAmount("SG$42.00", "sgd"), 42);
  });

  it("rejects Infinity overflow numbers", () => {
    assert.equal(findPriceMatches("$" + "9".repeat(310), "usd").length, 0);
    assert.equal(findPriceMatches("$1" + "0".repeat(300) + " trillion", "usd").length, 0);
  });
});

// ═══════════════════════════════════════════════════════════════════
// Full text conversion & formatting
// ═══════════════════════════════════════════════════════════════════

describe("Full text conversion and formatting", () => {
  it("converts text cleanly and guards invalid exchange rates", () => {
    const rate = 84;
    const full = convertTextString("Revenue was $4 million last quarter", "usd", "inr", rate);
    assert.ok(full.includes("₹") && full.includes("33,60,00,000"));
    assert.equal(convertTextString("$4 million", "usd", "inr", rate, { compact: true }), "₹33.6Cr");
    assert.equal(convertTextString("$10", "usd", "inr", NaN), "$10");
    assert.equal(convertTextString("$10", "usd", "inr", 0), "$10");
    assert.equal(convertTextString("$10", "usd", "inr", -5), "$10");
    assert.equal(convertTextString("$10", "usd", "inr", Infinity), "$10");
    assert.equal(convertTextString("$10", "usd", "unknown", rate), "$10");
  });

  it("formats compact values and falls back to standard below each locale threshold", () => {
    assert.equal(formatCurrency(2_500_000, "usd", { compact: true }), "$2.5M");
    assert.equal(formatCurrency(1_250_000, "cad", { compact: true }), "C$1.25M");
    assert.equal(formatCurrency(1_500_000, "jpy", { compact: true }), "¥150万");
    // Below JPY (10,000) and EUR/CHF/CNY compact thresholds: must retain grouping & decimals
    assert.equal(formatCurrency(1234.56, "jpy", { compact: true }), "¥1,235");
    assert.ok(formatCurrency(1234.5, "eur", { compact: true }).includes("1.234,50"));
    assert.ok(formatCurrency(1234.5, "cny", { compact: true }).includes("1,234.50"));

    // Negative compact CHF must not have a stray NBSP after '-'
    const negChf = formatCurrencyParts(-1_500_000, "chf", { compact: true });
    assert.ok(!/^-\s/.test(negChf.whole), `Unexpected space after minus: ${JSON.stringify(negChf.whole)}`);
  });

  it("handles -0, non-finite amounts, and unknown currency safely", () => {
    assert.equal(formatCurrency(-0, "usd"), "$0.00");
    assert.equal(formatCurrency(-0.001, "usd"), "$0.00");
    assert.equal(formatCurrency(-0.1, "jpy"), "¥0");
    assert.equal(formatCurrency(NaN, "unknown"), "NaN");
    assert.equal(formatCurrency(Infinity, "usd"), "Infinity");
    assert.equal(createCurrencyRegex("invalid"), null);
  });

  it("splits structured parts cleanly for all 10 currencies without double symbols", () => {
    for (const code of Object.keys(CURRENCIES)) {
      const parts = formatCurrencyParts(1234.56, code);
      assert.equal(parts.symbol, CURRENCIES[code].symbol);
      assert.ok(!/[¥￥$€]/.test(parts.whole), `${code} whole has symbol: ${parts.whole}`);
      if (code === "jpy") {
        assert.equal(parts.decimal, "");
        assert.equal(parts.fraction, "");
      } else {
        assert.equal(parts.fraction, "56");
        assert.equal(parts.decimal, code === "eur" ? "," : ".");
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════
// Domain & URL utilities
// ═══════════════════════════════════════════════════════════════════

describe("getRootDomain and isSupportedWebUrl", () => {
  it("normalizes case, trailing dots, IPv4, IPv6, ports, ccSLDs, and gTLDs", () => {
    assert.equal(getRootDomain(""), "");
    assert.equal(getRootDomain(null), "");
    assert.equal(getRootDomain(123), "");
    assert.equal(getRootDomain("127.0.0.1"), "127.0.0.1");
    assert.equal(getRootDomain("::1"), "::1");
    assert.equal(getRootDomain("[2001:DB8::1]"), "[2001:db8::1]");
    assert.equal(getRootDomain("WWW.GOOGLE.COM:8080"), "google.com");
    assert.equal(getRootDomain("LOCALHOST"), "localhost");
    assert.equal(getRootDomain("WWW.EXAMPLE.COM."), "example.com");
    assert.equal(getRootDomain("www.amazon.co.uk."), "amazon.co.uk");
    assert.equal(getRootDomain("my-app.github.io."), "my-app.github.io");
    assert.equal(getRootDomain("mail.org.com"), "org.com");
    assert.equal(getRootDomain("www.edu.dev"), "edu.dev");
  });

  it("allows only http and https URLs with a hostname", () => {
    assert.equal(isSupportedWebUrl("https://example.com/product"), true);
    assert.equal(isSupportedWebUrl("HTTPS://[::1]:8080/"), true);
    assert.equal(isSupportedWebUrl("http://localhost:3000"), true);
    for (const url of [
      "", null, undefined, "not a url",
      "chrome://extensions", "edge://settings", "about:blank",
      "chrome-extension://abc/popup.html", "moz-extension://abc/popup.html",
      "file:///a.html", "javascript:alert(1)", "data:text/html,hi", "ftp://example.com",
    ]) {
      assert.equal(isSupportedWebUrl(url), false, `Should reject ${url}`);
    }
  });
});
