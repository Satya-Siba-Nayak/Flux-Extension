/**
 * Lightweight zero-dependency DOM tests for content.js using Node's vm module.
 * Executes real currency-utils.js + content.js against a minimal DOM implementation.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const FluxUtils = require("../currency-utils.js");

const CONTENT_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "content.js"),
  "utf8",
);

// ── Minimal DOM implementation covering what content.js uses ────

const NODE_TYPE = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_FRAGMENT_NODE: 11 };

function camelToDash(str) {
  return str.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function matchSimpleSelector(el, sel) {
  if (!el || el.nodeType !== NODE_TYPE.ELEMENT_NODE) return false;
  sel = sel.trim();
  if (!sel) return false;

  // Handle :not(...)
  const notMatch = sel.match(/^(.*):not\(([^)]+)\)$/);
  if (notMatch) {
    const [, base, excluded] = notMatch;
    if (base && !matchSimpleSelector(el, base)) return false;
    return !matchSimpleSelector(el, excluded);
  }

  // Extract attribute selectors
  let remaining = sel;
  const attrRegex = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
  let m;
  while ((m = attrRegex.exec(sel)) !== null) {
    const [, attrName, expected] = m;
    if (!el.hasAttribute(attrName)) return false;
    if (expected !== undefined && el.getAttribute(attrName) !== expected) return false;
    remaining = remaining.replace(m[0], "");
  }

  // Extract IDs
  const idMatch = remaining.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch) {
    if (el.getAttribute("id") !== idMatch[1]) return false;
    remaining = remaining.replace(idMatch[0], "");
  }

  // Extract classes
  const classes = remaining.match(/\.[a-zA-Z0-9_-]+/g) || [];
  for (const cls of classes) {
    if (!el.classList.contains(cls.slice(1))) return false;
    remaining = remaining.replace(cls, "");
  }

  // Tag name
  remaining = remaining.trim();
  if (remaining && remaining !== "*" && el.tagName !== remaining.toUpperCase()) {
    return false;
  }

  return true;
}

function matchesSelectorList(el, selectorList) {
  return selectorList.split(",").some((s) => matchSimpleSelector(el, s));
}

class FakeNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentElement = null;
    this.childNodes = [];
    this.isConnected = true;
  }
  appendChild(child) {
    if (child.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
      const items = [...child.childNodes];
      child.childNodes = [];
      for (const item of items) this.appendChild(item);
      return child;
    }
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  replaceChild(newChild, oldChild) {
    const idx = this.childNodes.indexOf(oldChild);
    if (idx < 0) return oldChild;
    oldChild.parentElement = null;
    if (newChild.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
      const items = [...newChild.childNodes];
      newChild.childNodes = [];
      for (const item of items) {
        if (item.parentElement) item.parentElement.removeChild(item);
        item.parentElement = this;
      }
      this.childNodes.splice(idx, 1, ...items);
    } else {
      if (newChild.parentElement) newChild.parentElement.removeChild(newChild);
      newChild.parentElement = this;
      this.childNodes.splice(idx, 1, newChild);
    }
    return oldChild;
  }
  replaceWith(...nodes) {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    const idx = parent.childNodes.indexOf(this);
    if (idx < 0) return;
    const flat = [];
    for (const n of nodes) {
      if (n.parentElement) n.parentElement.removeChild(n);
      n.parentElement = parent;
      flat.push(n);
    }
    this.parentElement = null;
    parent.childNodes.splice(idx, 1, ...flat);
  }
  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val) {
    for (const c of this.childNodes) c.parentElement = null;
    this.childNodes = [];
    const str = String(val);
    if (str.length > 0) this.appendChild(new FakeText(str));
  }
}

class FakeText extends FakeNode {
  constructor(text) {
    super(NODE_TYPE.TEXT_NODE);
    this._text = String(text);
  }
  get textContent() {
    return this._text;
  }
  set textContent(val) {
    this._text = String(val);
  }
}

class FakeFragment extends FakeNode {
  constructor() {
    super(NODE_TYPE.DOCUMENT_FRAGMENT_NODE);
  }
}

class FakeElement extends FakeNode {
  constructor(tagName, attrs = {}) {
    super(NODE_TYPE.ELEMENT_NODE);
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map();
    this.style = { display: "" };
    const self = this;
    this.dataset = new Proxy(
      {},
      {
        get(_t, prop) {
          const val = self.attrs.get(`data-${camelToDash(String(prop))}`);
          return val === undefined ? undefined : val;
        },
        set(_t, prop, value) {
          self.attrs.set(`data-${camelToDash(String(prop))}`, String(value));
          return true;
        },
        deleteProperty(_t, prop) {
          self.attrs.delete(`data-${camelToDash(String(prop))}`);
          return true;
        },
      },
    );
    this.classList = {
      contains: (c) => self.getClasses().includes(c),
      add: (c) => {
        const list = self.getClasses();
        if (!list.includes(c)) self.attrs.set("class", [...list, c].join(" "));
      },
    };
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
  }
  getClasses() {
    return (this.attrs.get("class") || "").split(/\s+/).filter(Boolean);
  }
  get className() {
    return this.attrs.get("class") || "";
  }
  set className(val) {
    this.attrs.set("class", String(val));
  }
  get title() {
    return this.attrs.get("title") || "";
  }
  set title(val) {
    this.attrs.set("title", String(val));
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === NODE_TYPE.ELEMENT_NODE);
  }
  get isContentEditable() {
    const val = this.getAttribute("contenteditable");
    return val === "" || val === "true" || val === "plaintext-only";
  }
  hasAttribute(name) {
    return this.attrs.has(name);
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  matches(selectorList) {
    return matchesSelectorList(this, selectorList);
  }
  closest(selectorList) {
    let cur = this;
    while (cur && cur.nodeType === NODE_TYPE.ELEMENT_NODE) {
      if (matchesSelectorList(cur, selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selectorList) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === NODE_TYPE.ELEMENT_NODE) {
          if (matchesSelectorList(child, selectorList)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }
}

function el(tag, attrs = {}, ...children) {
  const node = new FakeElement(tag, attrs);
  for (const child of children) {
    node.appendChild(typeof child === "string" ? new FakeText(child) : child);
  }
  return node;
}

function createContentHarness({ hostname = "shop.example.com", storage = {}, body, deferInit = false }) {
  let initCallback = null;
  let storageChangedListener = null;
  let observerConnected = false;

  const doc = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (t) => new FakeText(t),
    createDocumentFragment: () => new FakeFragment(),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener() {},
    createTreeWalker(root, filter) {
      const list = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (filter === 4 && child.nodeType === NODE_TYPE.TEXT_NODE) {
            list.push(child);
          } else if (child.nodeType === NODE_TYPE.ELEMENT_NODE) {
            walk(child);
          }
        }
      };
      walk(root);
      let idx = -1;
      return {
        nextNode() {
          idx++;
          return idx < list.length ? list[idx] : null;
        },
      };
    },
  };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {
      observerConnected = true;
    }
    disconnect() {
      observerConnected = false;
    }
    takeRecords() {
      return [];
    }
  }

  const chrome = {
    runtime: { lastError: null },
    storage: {
      local: {
        get(_keys, cb) {
          if (deferInit) {
            initCallback = () => cb({ ...storage });
          } else {
            cb({ ...storage });
          }
        },
      },
      onChanged: {
        addListener(fn) {
          storageChangedListener = fn;
        },
      },
    },
  };

  const sandbox = {
    window: { location: { hostname } },
    document: doc,
    Node: NODE_TYPE,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: FakeMutationObserver,
    chrome,
    FluxUtils,
    WeakSet,
    Set,
    Array,
    Object,
    String,
    Boolean,
    isFinite,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: clearTimeout,
  };

  vm.runInNewContext(CONTENT_SOURCE, sandbox, { filename: "content.js" });

  return {
    body,
    isObserverConnected: () => observerConnected,
    resolveInit: () => initCallback && initCallback(),
    emitChange(changes) {
      Object.entries(changes).forEach(([k, v]) => {
        storage[k] = v.newValue;
      });
      storageChangedListener(changes, "local");
    },
  };
}

describe("content.js DOM conversion, skip rules, and revert", () => {
  it("wraps each match individually, preserves hover title, sets aria-hidden badge, and respects SKIP_SELECTOR", () => {
    const body = el(
      "body",
      {},
      el("p", { id: "plain" }, "Items cost $10 and $20."),
      el("code", { id: "code" }, "$99"),
      el("pre", { id: "pre" }, el("span", {}, "$88")),
      el("div", { id: "edit", contenteditable: "true" }, "$77"),
      el("div", { id: "readonly", contenteditable: "false" }, "$5"),
    );

    createContentHarness({
      body,
      storage: { baseCurrency: "usd", targetCurrency: "inr", exchangeRate: 84, enabled: true, showBadge: true },
    });

    const convertedSpans = body.querySelectorAll(".flux-converted");
    assert.equal(convertedSpans.length, 3); // $10, $20, and $5 inside contenteditable="false"
    assert.equal(convertedSpans[0].dataset.originalPrice, "$10");
    assert.equal(convertedSpans[0].title, "Converted from $10");
    assert.equal(convertedSpans[0].querySelector(".flux-converted-badge").getAttribute("aria-hidden"), "true");
    assert.equal(body.querySelectorAll("#code")[0].textContent, "$99");
    assert.equal(body.querySelectorAll("#pre")[0].textContent, "$88");
    assert.equal(body.querySelectorAll("#edit")[0].textContent, "$77");
  });

  it("handles Amazon .a-price conversion and exact revert without duplicate dots, preserving title", () => {
    const decimal = el("span", { class: "a-price-decimal" }, ".");
    const whole = el("span", { class: "a-price-whole" }, "19", decimal);
    const symbol = el("span", { class: "a-price-symbol" }, "$");
    const fraction = el("span", { class: "a-price-fraction" }, "99");
    const offscreen = el("span", { class: "a-offscreen" }, "$19.99");
    const price = el("span", { class: "a-price", title: "Original tooltip" }, offscreen, symbol, whole, fraction);
    const body = el("body", {}, price);

    const h = createContentHarness({
      body,
      storage: { baseCurrency: "usd", targetCurrency: "inr", exchangeRate: 84, enabled: true, showBadge: true },
    });

    assert.equal(symbol.textContent, "₹");
    assert.equal(price.dataset.fluxConverted, "true");

    // Toggle off and on twice — must NEVER accumulate dots or lose native title
    h.emitChange({ enabled: { newValue: false } });
    assert.equal(symbol.textContent, "$");
    assert.equal(whole.textContent, "19.");
    assert.equal(fraction.textContent, "99");
    assert.equal(price.title, "Original tooltip");

    h.emitChange({ enabled: { newValue: true } });
    h.emitChange({ enabled: { newValue: false } });
    assert.equal(whole.textContent, "19.");
    assert.equal(price.title, "Original tooltip");
  });

  it("hides .a-price-decimal for JPY target and preserves cents when converting JPY -> USD without .a-price-fraction", () => {
    // USD -> JPY
    const dec = el("span", { class: "a-price-decimal" }, ".");
    const w1 = el("span", { class: "a-price-whole" }, "10", dec);
    const p1 = el(
      "span",
      { class: "a-price" },
      el("span", { class: "a-offscreen" }, "$10.00"),
      el("span", { class: "a-price-symbol" }, "$"),
      w1,
      el("span", { class: "a-price-fraction" }, "00"),
    );
    const b1 = el("body", {}, p1);
    const h1 = createContentHarness({
      body: b1,
      storage: { baseCurrency: "usd", targetCurrency: "jpy", exchangeRate: 150, enabled: true, showBadge: false },
    });
    assert.equal(dec.style.display, "none");
    h1.emitChange({ enabled: { newValue: false } });
    assert.equal(dec.style.display, "");

    // JPY -> USD (no fraction element)
    const w2 = el("span", { class: "a-price-whole" }, "1,000");
    const s2 = el("span", { class: "a-price-symbol" }, "¥");
    const p2 = el("span", { class: "a-price" }, el("span", { class: "a-offscreen" }, "¥1,000"), s2, w2);
    const b2 = el("body", {}, p2);
    createContentHarness({
      body: b2,
      storage: { baseCurrency: "jpy", targetCurrency: "usd", exchangeRate: 0.00667, enabled: true, showBadge: false },
    });
    assert.equal(s2.textContent, "$");
    assert.equal(w2.textContent, "6.67");
  });

  it("preserves surrounding text in .a-color-price and never overwrites icon [aria-hidden=true]", () => {
    const icon = el("i", { "aria-hidden": "true" });
    const mixedPrice = el("span", { class: "a-color-price" }, "Save $5.00 (20%)");
    const structuredWithIcon = el(
      "span",
      { class: "a-price" },
      el("span", { class: "a-offscreen" }, "$10.00"),
      icon,
    );
    const body = el("body", {}, mixedPrice, structuredWithIcon);

    createContentHarness({
      body,
      storage: { baseCurrency: "usd", targetCurrency: "inr", exchangeRate: 84, enabled: true, showBadge: false },
    });

    assert.ok(mixedPrice.textContent.startsWith("Save "));
    assert.ok(mixedPrice.textContent.includes("₹420.00"));
    assert.ok(mixedPrice.textContent.endsWith(" (20%)"));
    assert.equal(icon.textContent, "");
    assert.equal(structuredWithIcon.dataset.fluxConverted, undefined);
  });

  it("defers early storage.onChanged until initialize() resolves so disabled domains stay unconverted", () => {
    const body = el("body", {}, el("p", {}, "$50"));
    const h = createContentHarness({
      hostname: "SUB.Amazon.CO.UK",
      body,
      deferInit: true,
      storage: {
        baseCurrency: "usd",
        targetCurrency: "inr",
        exchangeRate: 84,
        enabled: true,
        showBadge: true,
        disabledDomains: ["amazon.co.uk"],
      },
    });

    // Storage event fires before initialize() finishes
    h.emitChange({ exchangeRate: { newValue: 85 } });
    assert.equal(body.querySelectorAll(".flux-converted").length, 0);

    // First init sees pendingStorageChange and re-runs initialize()
    h.resolveInit();
    h.resolveInit();

    assert.equal(body.querySelectorAll(".flux-converted").length, 0);
    assert.equal(h.isObserverConnected(), false);
  });

  it("handles showBadge fast path, compactFormat toggle, and ignores unrelated disabledDomains changes", () => {
    const p = el("p", {}, "$4 million");
    const body = el("body", {}, p);
    const h = createContentHarness({
      hostname: "news.example.com",
      body,
      storage: {
        baseCurrency: "usd",
        targetCurrency: "inr",
        exchangeRate: 84,
        enabled: true,
        showBadge: true,
        compactFormat: false,
        disabledDomains: [],
      },
    });

    assert.equal(body.querySelectorAll(".flux-converted-badge").length, 1);

    h.emitChange({ showBadge: { newValue: false } });
    assert.equal(body.querySelectorAll(".flux-converted-badge").length, 0);

    h.emitChange({ showBadge: { newValue: true } });
    assert.equal(body.querySelectorAll(".flux-converted-badge").length, 1);

    // Unrelated domain disabled: must keep existing converted span instance untouched
    const originalSpan = body.querySelectorAll(".flux-converted")[0];
    h.emitChange({ disabledDomains: { newValue: ["other.org"] } });
    assert.equal(body.querySelectorAll(".flux-converted")[0], originalSpan);

    // Compact format toggle re-renders as ₹33.6Cr
    h.emitChange({ compactFormat: { newValue: true } });
    assert.ok(body.querySelectorAll(".flux-converted")[0].textContent.includes("₹33.6Cr"));
  });
});
