import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(
  new URL("../src/public/js/tickets-realtime.js", import.meta.url),
  "utf8"
);

function createBrowser(updatedMetrics) {
  const listeners = new Map();

  const result = {
    panel: null,
    metrics: null,
    url: null,
  };

  const currentPanel = {
    replaceWith(node) {
      result.panel = node;
    },
  };

  const currentMetrics = {
    replaceWith(node) {
      result.metrics = node;
    },
  };

  const currentSubtitle = {
    textContent: "0 ticket(s) accessibles",
  };

  const updatedPanel = { kind: "updated-panel" };

  const updatedSubtitle = {
    textContent: "2 ticket(s) accessibles",
  };

  const elements = {
    '.panel[aria-label="Liste des tickets"]': currentPanel,
    ".subtitle": currentSubtitle,
    ".dashboard-metrics": currentMetrics,
  };

  const updatedElements = {
    '.panel[aria-label="Liste des tickets"]': updatedPanel,
    ".subtitle": updatedSubtitle,
    ".dashboard-metrics": updatedMetrics,
  };

  const window = {
    location: {
      pathname: "/tickets",
      search: "?status=OUVERT&q=imprimante",
    },

    io() {
      return {
        on(event, handler) {
          listeners.set(event, handler);
        },
      };
    },

    async fetch(url, options) {
      result.url = url;

      assert.equal(options.credentials, "same-origin");
      assert.equal(options.cache, "no-store");

      return {
        ok: true,
        redirected: false,
        async text() {
          return "<html>Updated dashboard</html>";
        },
      };
    },

    DOMParser: class {
      parseFromString() {
        return {
          querySelector(selector) {
            return updatedElements[selector] ?? null;
          },
        };
      }
    },
  };

  const document = {
    querySelector(selector) {
      return elements[selector] ?? null;
    },

    importNode(node) {
      return node;
    },
  };

  runInNewContext(source, { window, document });

  return {
    listeners,
    result,
    currentSubtitle,
    updatedPanel,
  };
}

test("Temps réel : actualise tableau, sous-titre et compteurs", async () => {
  const updatedMetrics = {
    counts: {
      total: 2,
      open: 1,
      inProgress: 1,
    },
  };

  const browser = createBrowser(updatedMetrics);

  assert.equal(
    typeof browser.listeners.get("ticket:created"),
    "function"
  );

  await browser.listeners.get("ticket:created")();

  assert.equal(
    browser.result.url,
    "/tickets?status=OUVERT&q=imprimante"
  );

  assert.equal(browser.result.panel, browser.updatedPanel);

  assert.equal(
    browser.currentSubtitle.textContent,
    "2 ticket(s) accessibles"
  );

  assert.equal(browser.result.metrics, updatedMetrics);

  assert.deepEqual(browser.result.metrics.counts, {
    total: 2,
    open: 1,
    inProgress: 1,
  });
});

test("Temps réel : absence de compteurs sans erreur", async () => {
  const browser = createBrowser(null);

  await browser.listeners.get("ticket:created")();

  assert.equal(browser.result.panel, browser.updatedPanel);
  assert.equal(browser.result.metrics, null);
});
