// Popup script for Flux Currency Converter

document.addEventListener("DOMContentLoaded", () => {
  const exchangeSection = document.getElementById("exchangeSection");
  const baseCurrencySelect = document.getElementById("baseCurrency");
  const targetCurrencySelect = document.getElementById("targetCurrency");
  const swapBtn = document.getElementById("swapCurrencies");
  const currentRateEl = document.getElementById("currentRate");
  const lastUpdatedEl = document.getElementById("lastUpdated");
  const refreshBtn = document.getElementById("refreshRate");
  const showBadgeToggle = document.getElementById("showBadge");
  const enabledToggle = document.getElementById("enabled");
  const compactFormatToggle = document.getElementById("compactFormat");
  const themeBtn = document.getElementById("themeBtn");
  const statusAnnouncer = document.getElementById("statusAnnouncer");

  const sitePowerBtn = document.getElementById("sitePower");
  const disabledSection = document.getElementById("disabledSection");
  const disabledList = document.getElementById("disabledList");

  const rateDisplayEl = document.getElementById("rateDisplay");
  const calcInput = document.getElementById("calcInput");
  const calcResult = document.getElementById("calcResult");
  const calcBaseSymbol = document.getElementById("calcBaseSymbol");
  const calcTargetSymbol = document.getElementById("calcTargetSymbol");

  const CURRENCY_KEYS = Object.keys(FluxUtils.CURRENCIES);
  const MAX_CALC_RESULT = 1e15;

  let currentHostname = null;
  let currentRootDomain = null;
  let tabsReady = false;
  let settingsReady = false;
  let showInverseRate = false;
  let currentRateValue = null;
  let lastUpdateValue = null;
  let currentErrorMessage = null;
  let disabledDomains = [];
  let prevBase = baseCurrencySelect.value;
  let prevTarget = targetCurrencySelect.value;
  let isSwapping = false;
  let isFetching = false;
  let lastCalcCopyValue = "";
  let copyFeedbackTimer = null;

  // ── Request tracking for race condition prevention ────────────
  let currentRequestId = 0;
  let debounceTimer = null;

  function announce(message) {
    if (!statusAnnouncer) return;
    statusAnnouncer.textContent = "";
    requestAnimationFrame(() => {
      statusAnnouncer.textContent = message;
    });
  }

  function getSymbol(code) {
    return FluxUtils.CURRENCIES[code]?.symbol || code.toUpperCase();
  }

  function isValidCurrency(code) {
    return typeof code === "string" && Object.prototype.hasOwnProperty.call(FluxUtils.CURRENCIES, code);
  }

  function normalizeDomain(domain) {
    return typeof domain === "string" ? domain.trim().toLowerCase().replace(/\.+$/, "") : "";
  }

  function isRestrictedStoreUrl(urlString) {
    try {
      const url = new URL(urlString);
      const host = url.hostname.toLowerCase();
      if (host === "chromewebstore.google.com" || host === "addons.mozilla.org") {
        return true;
      }
      if (host === "chrome.google.com" && url.pathname.startsWith("/webstore")) {
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  function applyTheme(theme) {
    const resolved = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", resolved);
    try {
      localStorage.setItem("fluxTheme", resolved);
    } catch {
      // Ignore storage access errors
    }
    if (themeBtn) {
      const label = resolved === "light" ? "Switch to Dark Mode" : "Switch to Light Mode";
      themeBtn.title = label;
      themeBtn.setAttribute("aria-label", label);
    }
  }

  function clearPendingTimers() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (copyFeedbackTimer !== null) {
      clearTimeout(copyFeedbackTimer);
      copyFeedbackTimer = null;
    }
  }

  function setRateText(text) {
    currentRateEl.textContent = text;
    currentRateEl.classList.remove("massive-rate--sm", "massive-rate--xs");
    if (text.length > 16) {
      currentRateEl.classList.add("massive-rate--xs");
    } else if (text.length > 13) {
      currentRateEl.classList.add("massive-rate--sm");
    }
  }

  function setLoadingState(loadingText = "Loading...") {
    isFetching = true;
    currentRateValue = null;
    currentErrorMessage = null;
    exchangeSection?.classList.remove("is-error");
    setRateText(loadingText);
    updateCalculator();
  }

  function syncSitePowerAvailability() {
    if (!tabsReady || !settingsReady) {
      sitePowerBtn.disabled = true;
      return;
    }
    if (!currentRootDomain) {
      sitePowerBtn.disabled = true;
      sitePowerBtn.classList.remove("active", "inactive");
      sitePowerBtn.setAttribute("aria-pressed", "false");
      sitePowerBtn.setAttribute("aria-label", "Site toggle unavailable on this page");
      sitePowerBtn.title = "Not available on this page";
      return;
    }
    sitePowerBtn.disabled = false;
    updateSiteUI();
  }

  // ── Initialize (query active tab and storage in parallel) ────
  chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
    if (!chrome.runtime.lastError) {
      const tab = tabs?.[0];
      if (tab?.url && FluxUtils.isSupportedWebUrl(tab.url) && !isRestrictedStoreUrl(tab.url)) {
        try {
          const parsedHost = normalizeDomain(new URL(tab.url).hostname);
          currentHostname = parsedHost || null;
          currentRootDomain = parsedHost ? FluxUtils.getRootDomain(parsedHost) : null;
        } catch {
          currentHostname = null;
          currentRootDomain = null;
        }
      }
    }
    tabsReady = true;
    syncSitePowerAvailability();
  });

  function loadSettings() {
    chrome.storage.local.get(
      [
        "baseCurrency",
        "targetCurrency",
        "exchangeRate",
        "lastUpdate",
        "enabled",
        "showBadge",
        "compactFormat",
        "disabledDomains",
        "theme",
      ],
      (data) => {
        if (chrome.runtime.lastError || !data) {
          settingsReady = true;
          syncSitePowerAvailability();
          updateRateDisplay(null, null, "Unable to read settings");
          return;
        }

        const storedBase = typeof data.baseCurrency === "string" ? data.baseCurrency.toLowerCase() : "";
        const storedTarget = typeof data.targetCurrency === "string" ? data.targetCurrency.toLowerCase() : "";

        let resolvedBase = isValidCurrency(storedBase) ? storedBase : "usd";
        let resolvedTarget = isValidCurrency(storedTarget) ? storedTarget : "inr";
        if (resolvedBase === resolvedTarget) {
          resolvedTarget = CURRENCY_KEYS.find((k) => k !== resolvedBase) || "inr";
        }

        baseCurrencySelect.value = resolvedBase;
        targetCurrencySelect.value = resolvedTarget;
        prevBase = resolvedBase;
        prevTarget = resolvedTarget;

        enabledToggle.checked = Object.prototype.hasOwnProperty.call(data, "enabled")
          ? Boolean(data.enabled)
          : true;
        showBadgeToggle.checked = Object.prototype.hasOwnProperty.call(data, "showBadge")
          ? Boolean(data.showBadge)
          : true;
        compactFormatToggle.checked = Boolean(data.compactFormat);

        applyTheme(data.theme || "dark");

        disabledDomains = Array.isArray(data.disabledDomains)
          ? data.disabledDomains.filter((d) => typeof d === "string" && d.trim().length > 0)
          : [];

        settingsReady = true;
        syncSitePowerAvailability();
        renderDisabledList();

        if (typeof data.exchangeRate === "number" && Number.isFinite(data.exchangeRate) && data.exchangeRate > 0) {
          updateRateDisplay(data.exchangeRate, data.lastUpdate);
        } else {
          // Fresh install or prior offline state: trigger fetch automatically
          triggerRateFetch({ bypassCache: false });
        }

        // Enable theme transitions only after initial paint to avoid fading on open
        requestAnimationFrame(() => {
          document.documentElement.classList.add("theme-ready");
        });
      },
    );
  }

  // ── Formatting helpers ────────────────────────────────────────

  function getRateDecimals(value) {
    const abs = Math.abs(value);
    if (abs < 0.01) return 6;
    if (abs < 1) return 4;
    return 2;
  }

  function formatRateValue(value) {
    const decimals = getRateDecimals(value);
    return new Intl.NumberFormat(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  }

  function getCalcDecimals(value, currencyCode) {
    if (value === 0) return currencyCode === "jpy" ? 0 : 2;
    const abs = Math.abs(value);
    if (abs < 0.01) return 6;
    if (abs < 1) return 4;
    if (currencyCode === "jpy") return 0;
    return 2;
  }

  function formatCalcNumber(value, decimals) {
    return new Intl.NumberFormat(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  }

  // ── Exchange Rate & Calculator Logic ──────────────────────────

  function setCalcEmpty(label) {
    lastCalcCopyValue = "";
    if (calcResult) {
      calcResult.textContent = label;
      calcResult.disabled = true;
      calcResult.removeAttribute("aria-label");
    }
  }

  function updateCalculator() {
    if (copyFeedbackTimer !== null) {
      clearTimeout(copyFeedbackTimer);
      copyFeedbackTimer = null;
    }

    const base = baseCurrencySelect.value;
    const target = targetCurrencySelect.value;
    if (calcBaseSymbol) calcBaseSymbol.textContent = base.toUpperCase();
    if (calcTargetSymbol) calcTargetSymbol.textContent = target.toUpperCase();

    if (!currentRateValue || !calcResult || !calcInput) {
      setCalcEmpty("-");
      return;
    }

    const rawParsed = parseFloat(calcInput.value);
    if (isNaN(rawParsed) || rawParsed < 0) {
      setCalcEmpty("-");
      return;
    }

    // Normalize -0 to 0
    const val = rawParsed === 0 ? 0 : rawParsed;
    const result = val * currentRateValue;

    if (!Number.isFinite(result) || result > MAX_CALC_RESULT) {
      setCalcEmpty("Too large");
      return;
    }

    const safeResult = result === 0 ? 0 : result;
    const decimals = getCalcDecimals(safeResult, target);
    const formattedResult = formatCalcNumber(safeResult, decimals);
    lastCalcCopyValue = safeResult.toFixed(decimals);
    calcResult.textContent = formattedResult;
    calcResult.disabled = false;
    calcResult.setAttribute("aria-label", `Copy ${formattedResult} ${target.toUpperCase()}`);
  }

  function updateRateDisplay(rate, lastUpdate, errorMessage) {
    currentRateValue =
      typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : null;
    lastUpdateValue = lastUpdate;
    currentErrorMessage = errorMessage || null;

    rateDisplayEl.setAttribute("aria-pressed", String(showInverseRate));

    if (!currentRateValue) {
      exchangeSection?.classList.add("is-error");
      setRateText("Unavailable");
      lastUpdatedEl.textContent = errorMessage || "Check connection";
      updateCalculator();
      return;
    }

    const base = baseCurrencySelect.value;
    const target = targetCurrencySelect.value;

    let displayText;
    if (showInverseRate) {
      const inverseRate = 1 / currentRateValue;
      displayText = `1 ${getSymbol(target)} = ${formatRateValue(inverseRate)} ${getSymbol(base)}`;
    } else {
      displayText = `1 ${getSymbol(base)} = ${formatRateValue(currentRateValue)} ${getSymbol(target)}`;
    }
    setRateText(displayText);

    if (errorMessage) {
      exchangeSection?.classList.add("is-error");
      lastUpdatedEl.textContent = errorMessage;
    } else {
      exchangeSection?.classList.remove("is-error");
      if (typeof lastUpdate === "number" && Number.isFinite(lastUpdate) && lastUpdate > 0) {
        lastUpdatedEl.textContent = `Updated ${timeAgo(lastUpdate)}`;
      } else {
        lastUpdatedEl.textContent = "Not yet synced";
      }
    }

    updateCalculator();
  }

  function restorePersistedState(thisRequestId, errorMessage) {
    chrome.storage.local.get(
      ["baseCurrency", "targetCurrency", "exchangeRate", "lastUpdate"],
      (data) => {
        if (thisRequestId !== currentRequestId) return;
        isFetching = false;
        if (chrome.runtime.lastError || !data) {
          updateRateDisplay(null, null, errorMessage || "Check connection");
          return;
        }
        const storedBase = typeof data.baseCurrency === "string" ? data.baseCurrency.toLowerCase() : "";
        const storedTarget = typeof data.targetCurrency === "string" ? data.targetCurrency.toLowerCase() : "";
        if (isValidCurrency(storedBase)) baseCurrencySelect.value = storedBase;
        if (isValidCurrency(storedTarget)) targetCurrencySelect.value = storedTarget;
        prevBase = baseCurrencySelect.value;
        prevTarget = targetCurrencySelect.value;
        updateRateDisplay(data.exchangeRate, data.lastUpdate, errorMessage);
        if (errorMessage) announce(errorMessage);
      },
    );
  }

  function triggerRateFetch({ bypassCache }) {
    clearPendingTimers();
    const thisRequestId = ++currentRequestId;
    const base = baseCurrencySelect.value;
    const target = targetCurrencySelect.value;

    setLoadingState();
    refreshBtn.disabled = true;
    refreshBtn.setAttribute("aria-busy", "true");
    if (bypassCache) refreshBtn.classList.add("spinning");

    chrome.runtime.sendMessage(
      {
        action: "forceUpdate",
        baseCurrency: base,
        targetCurrency: target,
        bypassCache: Boolean(bypassCache),
      },
      (response) => {
        if (thisRequestId !== currentRequestId) return;

        isFetching = false;
        refreshBtn.disabled = false;
        refreshBtn.setAttribute("aria-busy", "false");
        refreshBtn.classList.remove("spinning");

        if (chrome.runtime.lastError || response?.status === "error") {
          restorePersistedState(thisRequestId, "Update failed — check connection");
          return;
        }

        if (response?.status === "stale") {
          restorePersistedState(thisRequestId);
          return;
        }

        if (
          typeof response?.exchangeRate === "number" &&
          response.baseCurrency === baseCurrencySelect.value &&
          response.targetCurrency === targetCurrencySelect.value
        ) {
          updateRateDisplay(response.exchangeRate, response.lastUpdate);
          announce(`Rate updated: ${currentRateEl.textContent}`);
        } else {
          restorePersistedState(thisRequestId);
        }
      },
    );
  }

  /**
   * Debounced currency change handler.
   * Immediately invalidates in-flight requests and resets stale rate state.
   */
  function handleCurrencyChange(changedSelect) {
    if (isSwapping) return;

    if (baseCurrencySelect.value === targetCurrencySelect.value) {
      if (changedSelect === baseCurrencySelect) {
        targetCurrencySelect.value = prevBase;
      } else {
        baseCurrencySelect.value = prevTarget;
      }
    }

    prevBase = baseCurrencySelect.value;
    prevTarget = targetCurrencySelect.value;
    showInverseRate = false;

    clearPendingTimers();
    ++currentRequestId;
    refreshBtn.disabled = false;
    refreshBtn.setAttribute("aria-busy", "false");
    refreshBtn.classList.remove("spinning");
    setLoadingState();

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      triggerRateFetch({ bypassCache: false });
    }, 300);
  }

  baseCurrencySelect.addEventListener("change", () => handleCurrencyChange(baseCurrencySelect));
  targetCurrencySelect.addEventListener("change", () => handleCurrencyChange(targetCurrencySelect));

  function swapCurrencies() {
    if (isSwapping) return;
    isSwapping = true;

    clearPendingTimers();
    ++currentRequestId;
    showInverseRate = false;
    baseCurrencySelect.disabled = true;
    targetCurrencySelect.disabled = true;
    swapBtn.disabled = true;
    refreshBtn.disabled = true;
    setLoadingState();

    const finishSwap = () => {
      const temp = baseCurrencySelect.value;
      baseCurrencySelect.value = targetCurrencySelect.value;
      targetCurrencySelect.value = temp;
      prevBase = baseCurrencySelect.value;
      prevTarget = targetCurrencySelect.value;

      baseCurrencySelect.disabled = false;
      targetCurrencySelect.disabled = false;
      swapBtn.disabled = false;
      refreshBtn.disabled = false;
      isSwapping = false;
      handleCurrencyChange();
    };

    const groups = document.querySelectorAll(".select-group");
    if (groups.length >= 2) {
      groups[0].classList.add("swapping-down");
      groups[1].classList.add("swapping-up");

      setTimeout(() => {
        groups[0].classList.remove("swapping-down");
        groups[1].classList.remove("swapping-up");
        finishSwap();
      }, 200);
    } else {
      finishSwap();
    }
  }

  swapBtn.addEventListener("click", swapCurrencies);

  refreshBtn.addEventListener("click", () => {
    if (isSwapping) return;
    triggerRateFetch({ bypassCache: true });
  });

  // ── Global Toggles (content scripts sync via chrome.storage.onChanged) ──

  showBadgeToggle.addEventListener("change", () => {
    chrome.storage.local.set({ showBadge: showBadgeToggle.checked });
  });

  enabledToggle.addEventListener("change", () => {
    chrome.storage.local.set({ enabled: enabledToggle.checked });
  });

  compactFormatToggle.addEventListener("change", () => {
    chrome.storage.local.set({ compactFormat: compactFormatToggle.checked });
  });

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      const newTheme = isLight ? "dark" : "light";
      applyTheme(newTheme);
      chrome.storage.local.set({ theme: newTheme });
    });
  }

  // ── Site Power ────────────────────────────────────────────────

  function isCurrentSiteDisabled() {
    return disabledDomains.some((raw) => {
      const d = normalizeDomain(raw);
      return Boolean(d) && (d === currentRootDomain || d === currentHostname);
    });
  }

  function updateSiteUI() {
    if (!currentRootDomain) {
      sitePowerBtn.classList.remove("active", "inactive");
      sitePowerBtn.setAttribute("aria-pressed", "false");
      sitePowerBtn.setAttribute("aria-label", "Site toggle unavailable on this page");
      sitePowerBtn.title = "Not available on this page";
      return;
    }
    const disabled = isCurrentSiteDisabled();
    sitePowerBtn.classList.toggle("active", !disabled);
    sitePowerBtn.classList.toggle("inactive", disabled);
    sitePowerBtn.setAttribute("aria-pressed", String(!disabled));
    const actionLabel = disabled
      ? `Enable Flux on ${currentRootDomain}`
      : `Disable Flux on ${currentRootDomain}`;
    sitePowerBtn.title = actionLabel;
    sitePowerBtn.setAttribute("aria-label", actionLabel);
  }

  sitePowerBtn.addEventListener("click", () => {
    if (!currentRootDomain || !settingsReady) return;

    if (isCurrentSiteDisabled()) {
      disabledDomains = disabledDomains.filter((raw) => {
        const d = normalizeDomain(raw);
        return d !== currentRootDomain && d !== currentHostname;
      });
    } else {
      disabledDomains = [...disabledDomains, currentRootDomain];
    }

    chrome.storage.local.set({ disabledDomains }, () => {
      if (chrome.runtime.lastError) return;
      updateSiteUI();
      renderDisabledList();
    });
  });

  // ── Disabled Sites ────────────────────────────────────────────

  function renderDisabledList(focusIndexAfterRemove) {
    disabledList.replaceChildren();
    if (disabledDomains.length === 0) {
      disabledSection.classList.add("is-hidden");
      if (focusIndexAfterRemove !== undefined) {
        compactFormatToggle?.focus();
      }
      return;
    }

    disabledSection.classList.remove("is-hidden");
    const buttons = [];

    disabledDomains.forEach((domain, index) => {
      const item = document.createElement("li");
      item.className = "disabled-item";

      const nameSpan = document.createElement("span");
      nameSpan.textContent = domain;
      nameSpan.title = domain;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "remove-btn";
      btn.textContent = "×";
      btn.title = `Re-enable ${domain}`;
      btn.setAttribute("aria-label", `Re-enable ${domain}`);
      btn.addEventListener("click", () => {
        const targetNorm = normalizeDomain(domain);
        disabledDomains = disabledDomains.filter((d) => normalizeDomain(d) !== targetNorm);
        chrome.storage.local.set({ disabledDomains }, () => {
          if (chrome.runtime.lastError) return;
          updateSiteUI();
          renderDisabledList(index);
          announce(`Re-enabled ${domain}`);
        });
      });

      item.appendChild(nameSpan);
      item.appendChild(btn);
      disabledList.appendChild(item);
      buttons.push(btn);
    });

    if (focusIndexAfterRemove !== undefined && buttons.length > 0) {
      const nextIdx = Math.min(focusIndexAfterRemove, buttons.length - 1);
      buttons[nextIdx].focus();
    }
  }

  // ── External storage sync (initial fetch completion, alarm updates, other popup windows) ──

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !settingsReady) return;

    if (changes.enabled) {
      enabledToggle.checked = Boolean(changes.enabled.newValue ?? true);
    }
    if (changes.showBadge) {
      showBadgeToggle.checked = Boolean(changes.showBadge.newValue ?? true);
    }
    if (changes.compactFormat) {
      compactFormatToggle.checked = Boolean(changes.compactFormat.newValue ?? false);
    }
    if (changes.theme) {
      applyTheme(changes.theme.newValue || "dark");
    }
    if (changes.disabledDomains) {
      disabledDomains = Array.isArray(changes.disabledDomains.newValue)
        ? changes.disabledDomains.newValue.filter((d) => typeof d === "string" && d.trim().length > 0)
        : [];
      updateSiteUI();
      renderDisabledList();
    }

    if (
      !isFetching &&
      !isSwapping &&
      debounceTimer === null &&
      (changes.exchangeRate || changes.lastUpdate || changes.baseCurrency || changes.targetCurrency)
    ) {
      chrome.storage.local.get(
        ["baseCurrency", "targetCurrency", "exchangeRate", "lastUpdate"],
        (data) => {
          if (chrome.runtime.lastError || !data || isFetching || isSwapping || debounceTimer !== null) {
            return;
          }
          const storedBase = typeof data.baseCurrency === "string" ? data.baseCurrency.toLowerCase() : "";
          const storedTarget = typeof data.targetCurrency === "string" ? data.targetCurrency.toLowerCase() : "";
          if (isValidCurrency(storedBase) && isValidCurrency(storedTarget) && storedBase !== storedTarget) {
            baseCurrencySelect.value = storedBase;
            targetCurrencySelect.value = storedTarget;
            prevBase = storedBase;
            prevTarget = storedTarget;
          }
          updateRateDisplay(data.exchangeRate, data.lastUpdate);
        },
      );
    }
  });

  // ── Calculator & Rate Toggle Listeners ────────────────────────

  if (rateDisplayEl) {
    rateDisplayEl.addEventListener("click", () => {
      if (isFetching || !currentRateValue) return;
      showInverseRate = !showInverseRate;
      updateRateDisplay(currentRateValue, lastUpdateValue, currentErrorMessage);
    });
  }

  if (calcInput) {
    calcInput.addEventListener("input", updateCalculator);
  }

  if (calcResult) {
    calcResult.addEventListener("click", () => {
      if (!lastCalcCopyValue || !navigator.clipboard?.writeText) return;
      const copiedValue = lastCalcCopyValue;
      navigator.clipboard
        .writeText(copiedValue)
        .then(() => {
          if (lastCalcCopyValue !== copiedValue) return;
          if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
          calcResult.textContent = "Copied!";
          announce("Copied converted amount");
          copyFeedbackTimer = setTimeout(() => {
            copyFeedbackTimer = null;
            updateCalculator();
          }, 1200);
        })
        .catch(() => {
          if (lastCalcCopyValue !== copiedValue) return;
          if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
          calcResult.textContent = "Copy failed";
          announce("Failed to copy amount");
          copyFeedbackTimer = setTimeout(() => {
            copyFeedbackTimer = null;
            updateCalculator();
          }, 1200);
        });
    });
  }

  // ── Helpers ───────────────────────────────────────────────────

  function timeAgo(ts) {
    const diff = Date.now() - ts;
    if (diff < -60_000) return new Date(ts).toLocaleDateString();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  loadSettings();
});
