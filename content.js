// Content script for Flux Currency Converter

let exchangeRate = null;
let baseCurrency = "usd";
let targetCurrency = "inr";
let isEnabled = true;
let showBadge = true;
let compactFormat = false;
let disabledDomains = [];
let isInitialized = false;
let pendingStorageChange = false;
let processedNodes = new WeakSet();
let pendingNodes = new Set();
let observerTimeout = null;
let observerRafId = null;

const SKIP_SELECTOR =
  'script, style, noscript, template, textarea, input, select, option, optgroup, datalist, code, pre, kbd, samp, svg, math, canvas, iframe, object, audio, video, title, meta, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"], [role="searchbox"], [data-flux-converted], .flux-converted';

const STRUCTURED_PRICE_SELECTOR =
  ".a-price:not([data-flux-converted]), .a-color-price:not([data-flux-converted]), .a-text-price:not([data-flux-converted])";

function hasValidRate() {
  return (
    typeof exchangeRate === "number" &&
    isFinite(exchangeRate) &&
    exchangeRate > 0 &&
    baseCurrency !== targetCurrency
  );
}

function isDomainDisabled() {
  const host = (window.location.hostname || "").toLowerCase().replace(/\.+$/, "");
  const root = FluxUtils.getRootDomain(host);
  return disabledDomains.some((raw) => {
    if (typeof raw !== "string") return false;
    const d = raw.trim().toLowerCase().replace(/\.+$/, "");
    if (!d) return false;
    return d === root || d === host || host.endsWith("." + d);
  });
}

function isSkippedElement(el) {
  if (!el) return true;
  if (el.isContentEditable) return true;
  if (el.matches && el.matches(SKIP_SELECTOR)) return true;
  if (el.closest && el.closest(SKIP_SELECTOR)) return true;
  return false;
}

// ── Badge Helpers ────────────────────────────────────────────────

function createBadge(originalText) {
  const badge = document.createElement("sup");
  badge.className = "flux-converted-badge";
  badge.textContent = "≈";
  badge.title = `Converted from ${originalText.trim()}`;
  badge.setAttribute("aria-hidden", "true");
  return badge;
}

function removeBadges() {
  document.querySelectorAll(".flux-converted-badge").forEach((b) => b.remove());
}

function addBadges() {
  document.querySelectorAll(".flux-converted, [data-flux-converted]").forEach((el) => {
    if (!el.querySelector(".flux-converted-badge") && el.dataset.originalPrice) {
      el.appendChild(createBadge(el.dataset.originalPrice));
    }
  });
}

// ── Text Node Conversion ─────────────────────────────────────────

function convertTextNode(node) {
  if (!node || processedNodes.has(node)) return;

  const parent = node.parentElement;
  if (!parent || isSkippedElement(parent)) return;

  if (!FluxUtils.CURRENCIES[baseCurrency] || !FluxUtils.CURRENCIES[targetCurrency]) {
    return;
  }

  const text = node.textContent;
  const matches = FluxUtils.findPriceMatches(text, baseCurrency);
  if (matches.length === 0) return;

  const fragment = document.createDocumentFragment();
  let lastIndex = 0;
  const createdSpans = [];

  for (const m of matches) {
    if (m.index > lastIndex) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex, m.index)));
    }

    const span = document.createElement("span");
    span.className = "flux-converted";
    span.dataset.originalPrice = m.rawMatch;
    span.title = `Converted from ${m.rawMatch.trim()}`;
    span.textContent = FluxUtils.formatCurrency(
      m.amount * exchangeRate,
      targetCurrency,
      { compact: compactFormat },
    );

    if (showBadge) {
      span.appendChild(createBadge(m.rawMatch));
    }

    fragment.appendChild(span);
    createdSpans.push(span);
    lastIndex = m.index + m.length;
  }

  if (lastIndex < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
  }

  parent.replaceChild(fragment, node);
  for (const span of createdSpans) {
    processedNodes.add(span);
  }
}

// ── Structured Price Conversion (Amazon .a-price etc.) ───────────

function saveOriginalTitle(el) {
  if (el.hasAttribute("title")) {
    el.dataset.origTitle = el.getAttribute("title");
  }
}

function convertStructuredPrices(root) {
  if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
  if (!FluxUtils.CURRENCIES[baseCurrency] || !FluxUtils.CURRENCIES[targetCurrency]) return;

  const candidates = [];
  if (root.matches && root.matches(STRUCTURED_PRICE_SELECTOR)) {
    candidates.push(root);
  }
  if (root.querySelectorAll) {
    candidates.push(...root.querySelectorAll(STRUCTURED_PRICE_SELECTOR));
  }

  for (const priceEl of candidates) {
    if (processedNodes.has(priceEl) || isSkippedElement(priceEl)) continue;
    const parentConverted = priceEl.closest("[data-flux-converted]");
    if (parentConverted && parentConverted !== priceEl) continue;

    const offscreen = priceEl.querySelector(".a-offscreen");
    const rawText = (offscreen ? offscreen.textContent : priceEl.textContent).trim();
    if (!rawText) continue;

    const matches = FluxUtils.findPriceMatches(rawText, baseCurrency);
    // Only apply structured replacement for a single standalone price (with optional leading '-').
    // Mixed text ("Save $5.00 (20%)") and ranges ("$10 - $20") fall through cleanly to convertTextNode.
    const isNegative = /^-\s*/.test(rawText);
    const unsignedRaw = rawText.replace(/^-\s*/, "");
    if (matches.length !== 1 || matches[0].rawMatch.trim() !== unsignedRaw) {
      continue;
    }

    const signedAmount = isNegative ? -matches[0].amount : matches[0].amount;
    const parts = FluxUtils.formatCurrencyParts(
      signedAmount * exchangeRate,
      targetCurrency,
      { compact: compactFormat },
    );

    const symbolEl = priceEl.querySelector(".a-price-symbol");
    const wholeEl = priceEl.querySelector(".a-price-whole");
    const fractionEl = priceEl.querySelector(".a-price-fraction");

    let updatedVisible = false;

    if (symbolEl && wholeEl) {
      symbolEl.dataset.origText = symbolEl.textContent;
      symbolEl.textContent = parts.symbol;

      const decimalEl = wholeEl.querySelector(".a-price-decimal");
      const origWholeText = Array.from(wholeEl.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join("");

      wholeEl.dataset.origWhole = origWholeText;
      if (!fractionEl && parts.fraction) {
        // Preserve cents when converting zero-decimal prices (e.g. JPY -> USD) with no .a-price-fraction
        wholeEl.textContent = `${parts.whole}${parts.decimal}${parts.fraction}`;
      } else {
        wholeEl.textContent = parts.whole;
      }

      if (decimalEl) {
        if (parts.fraction === "" || !fractionEl) {
          decimalEl.dataset.origDisplay = decimalEl.style.display;
          decimalEl.style.display = "none";
        } else if (parts.decimal && decimalEl.textContent !== parts.decimal) {
          decimalEl.dataset.origText = decimalEl.textContent;
          decimalEl.textContent = parts.decimal;
        }
        wholeEl.appendChild(decimalEl);
      }

      if (fractionEl) {
        fractionEl.dataset.origText = fractionEl.textContent;
        fractionEl.textContent = parts.fraction;
      }
      updatedVisible = true;
    } else if (!offscreen && priceEl.children.length === 0) {
      priceEl.dataset.origText = priceEl.textContent;
      priceEl.textContent = parts.formatted;
      updatedVisible = true;
    }

    if (!symbolEl || !wholeEl) {
      const ariaHiddenEls = priceEl.querySelectorAll('[aria-hidden="true"]');
      for (const ariaEl of ariaHiddenEls) {
        // Skip icon elements (<i>, etc.) and containers with child elements
        if (ariaEl.children.length > 0) continue;
        if (FluxUtils.findPriceMatches(ariaEl.textContent, baseCurrency).length > 0) {
          ariaEl.dataset.origText = ariaEl.textContent;
          ariaEl.textContent = parts.formatted;
          updatedVisible = true;
        }
      }
    }

    // Never stamp data-flux-converted or add a badge if no visible element was updated;
    // leaving it unmarked lets TreeWalker convert its inline text nodes accurately.
    if (!updatedVisible) continue;

    if (offscreen) {
      offscreen.dataset.origText = offscreen.textContent;
      offscreen.textContent = parts.formatted;
    }

    saveOriginalTitle(priceEl);
    priceEl.dataset.fluxConverted = "true";
    priceEl.dataset.originalPrice = rawText;
    priceEl.title = `Converted from ${rawText}`;

    if (showBadge) {
      priceEl.appendChild(createBadge(rawText));
    }

    processedNodes.add(priceEl);
  }
}

// ── Main Conversion Entry Point ──────────────────────────────────

function convertPrices(root) {
  if (!isEnabled || isDomainDisabled() || !hasValidRate()) return;
  if (!root || processedNodes.has(root)) return;

  if (root.nodeType === Node.TEXT_NODE) {
    convertTextNode(root);
    return;
  }

  if (root.nodeType !== Node.ELEMENT_NODE) return;
  if (isSkippedElement(root)) return;

  // Single non-recursive pass for structured price elements
  convertStructuredPrices(root);

  // Collect eligible text nodes first so DOM replacements don't disrupt traversal
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let current;
  while ((current = walker.nextNode())) {
    const parent = current.parentElement;
    if (!parent || isSkippedElement(parent)) continue;
    textNodes.push(current);
  }

  for (const textNode of textNodes) {
    convertTextNode(textNode);
  }
}

// ── Revert ───────────────────────────────────────────────────────

function revertPrices() {
  document.querySelectorAll(".flux-converted").forEach((el) => {
    const parent = el.parentElement;
    if (!parent) return;
    if (el.dataset.originalPrice !== undefined) {
      parent.replaceChild(document.createTextNode(el.dataset.originalPrice), el);
    } else {
      el.replaceWith(...el.childNodes);
    }
  });

  document.querySelectorAll("[data-flux-converted]").forEach((priceEl) => {
    if (priceEl.dataset.origText !== undefined) {
      priceEl.textContent = priceEl.dataset.origText;
      delete priceEl.dataset.origText;
    } else {
      priceEl.querySelectorAll("[data-orig-whole]").forEach((wholeEl) => {
        const decimalEl = wholeEl.querySelector(".a-price-decimal");
        wholeEl.textContent = wholeEl.dataset.origWhole;
        if (decimalEl) {
          if (decimalEl.dataset.origText !== undefined) {
            decimalEl.textContent = decimalEl.dataset.origText;
            delete decimalEl.dataset.origText;
          }
          if (decimalEl.dataset.origDisplay !== undefined) {
            decimalEl.style.display = decimalEl.dataset.origDisplay;
            delete decimalEl.dataset.origDisplay;
          }
          wholeEl.appendChild(decimalEl);
        }
        delete wholeEl.dataset.origWhole;
      });

      priceEl.querySelectorAll("[data-orig-text]").forEach((sub) => {
        sub.textContent = sub.dataset.origText;
        delete sub.dataset.origText;
      });
    }

    priceEl.querySelectorAll(".flux-converted-badge").forEach((b) => b.remove());
    if (priceEl.dataset.origTitle !== undefined) {
      priceEl.setAttribute("title", priceEl.dataset.origTitle);
      delete priceEl.dataset.origTitle;
    } else {
      priceEl.removeAttribute("title");
    }
    delete priceEl.dataset.fluxConverted;
    delete priceEl.dataset.originalPrice;
  });

  processedNodes = new WeakSet();
}

// ── MutationObserver ─────────────────────────────────────────────

const OBSERVER_OPTIONS = { childList: true, subtree: true, characterData: true };

function cancelPendingObserver() {
  if (observerTimeout !== null) {
    clearTimeout(observerTimeout);
    observerTimeout = null;
  }
  if (observerRafId !== null) {
    cancelAnimationFrame(observerRafId);
    observerRafId = null;
  }
  pendingNodes.clear();
}

function isFluxGeneratedNode(node) {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
  return (
    node.classList.contains("flux-converted") ||
    node.classList.contains("flux-converted-badge")
  );
}

function startObserver() {
  if (document.body) {
    observer.observe(document.body, OBSERVER_OPTIONS);
  }
}

function scheduleFlush() {
  // Throttle (never endlessly reset timeout) so continuous DOM updates never starve conversion
  if (observerTimeout !== null || observerRafId !== null) return;
  observerTimeout = setTimeout(() => {
    observerTimeout = null;
    observerRafId = requestAnimationFrame(() => {
      observerRafId = null;
      const nodes = Array.from(pendingNodes);
      pendingNodes.clear();
      for (const node of nodes) {
        if (node && node.isConnected !== false) {
          convertPrices(node);
        }
      }
      // Drop mutations generated by our own conversions to prevent observer feedback storms
      if (typeof observer.takeRecords === "function") {
        observer.takeRecords();
      }
    });
  }, 100);
}

const observer = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    if (mutation.type === "childList") {
      for (const node of mutation.addedNodes) {
        if (!isFluxGeneratedNode(node)) {
          pendingNodes.add(node);
        }
      }
    } else if (mutation.type === "characterData") {
      const target = mutation.target;
      const parent = target?.parentElement;
      if (parent && !isSkippedElement(parent)) {
        pendingNodes.add(target);
      }
    }
  }

  if (pendingNodes.size > 0) {
    scheduleFlush();
  }
});

// ── Sync via chrome.storage.onChanged ────────────────────────────

const WATCHED_KEYS = new Set([
  "exchangeRate",
  "baseCurrency",
  "targetCurrency",
  "enabled",
  "showBadge",
  "compactFormat",
  "disabledDomains",
]);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  const changedKeys = Object.keys(changes).filter((k) => WATCHED_KEYS.has(k));
  if (changedKeys.length === 0) return;

  // Defer storage changes arriving before initialize() resolves so disabled domains are never converted
  if (!isInitialized) {
    pendingStorageChange = true;
    return;
  }

  // Fast path: toggling badge alone never needs full DOM re-conversion
  if (changedKeys.length === 1 && changedKeys[0] === "showBadge") {
    showBadge = changes.showBadge.newValue ?? true;
    if (showBadge) {
      addBadges();
    } else {
      removeBadges();
    }
    return;
  }

  const wasDisabled = isDomainDisabled();

  if (changes.exchangeRate) exchangeRate = changes.exchangeRate.newValue ?? null;
  if (changes.baseCurrency) {
    baseCurrency = (changes.baseCurrency.newValue || "usd").toLowerCase();
  }
  if (changes.targetCurrency) {
    targetCurrency = (changes.targetCurrency.newValue || "inr").toLowerCase();
  }
  if (changes.enabled) isEnabled = changes.enabled.newValue ?? true;
  if (changes.showBadge) showBadge = changes.showBadge.newValue ?? true;
  if (changes.compactFormat) compactFormat = changes.compactFormat.newValue ?? false;
  if (changes.disabledDomains) {
    disabledDomains = Array.isArray(changes.disabledDomains.newValue)
      ? changes.disabledDomains.newValue
      : [];
  }

  // Skip full-page reconversion when an unrelated domain was toggled
  if (changedKeys.length === 1 && changedKeys[0] === "disabledDomains") {
    if (wasDisabled === isDomainDisabled()) return;
  }

  cancelPendingObserver();
  observer.disconnect();

  if (!isEnabled || isDomainDisabled() || !hasValidRate()) {
    revertPrices();
  } else {
    revertPrices();
    if (document.body) {
      convertPrices(document.body);
      startObserver();
    }
  }
});

// ── Initialization ───────────────────────────────────────────────

function applyLoadedSettings(data) {
  if (typeof data.exchangeRate === "number" && isFinite(data.exchangeRate)) {
    exchangeRate = data.exchangeRate;
  } else {
    exchangeRate = null;
  }
  if (data.baseCurrency) baseCurrency = String(data.baseCurrency).toLowerCase();
  if (data.targetCurrency) targetCurrency = String(data.targetCurrency).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(data, "enabled")) isEnabled = Boolean(data.enabled);
  if (Object.prototype.hasOwnProperty.call(data, "showBadge")) showBadge = Boolean(data.showBadge);
  if (Object.prototype.hasOwnProperty.call(data, "compactFormat")) {
    compactFormat = Boolean(data.compactFormat);
  }
  if (Array.isArray(data.disabledDomains)) disabledDomains = data.disabledDomains;
}

function runInitialConversion() {
  if (!isEnabled || isDomainDisabled() || !hasValidRate()) return;
  if (document.body) {
    convertPrices(document.body);
    startObserver();
  }
}

function initialize() {
  chrome.storage.local.get(
    [
      "exchangeRate",
      "baseCurrency",
      "targetCurrency",
      "enabled",
      "showBadge",
      "compactFormat",
      "disabledDomains",
    ],
    (data) => {
      if (chrome.runtime?.lastError || !data) return;

      applyLoadedSettings(data);

      if (pendingStorageChange) {
        pendingStorageChange = false;
        initialize();
        return;
      }

      isInitialized = true;

      if (document.body) {
        runInitialConversion();
      } else {
        document.addEventListener("DOMContentLoaded", runInitialConversion, { once: true });
      }
    },
  );
}

initialize();
