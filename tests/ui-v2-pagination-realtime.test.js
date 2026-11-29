import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(
  new URL("../src/public/js/tickets-realtime.js", import.meta.url),
  "utf8"
);

const panelSelector = '.panel[aria-label="Liste des tickets"]';
const paginationSelector =
  ".ticket-pagination, .pagination-empty";

function createBrowser(current, updated) {
  const listeners = new Map();

  const result = {
    panel: null,
    pagination: null,
    action: null,
    url: null,
  };

  const updatedPagination = updated
    ? { kind: updated }
    : null;

  const currentPagination = current
    ? {
        replaceWith(node) {
          result.pagination = node;
          result.action = "replace";
        },
        remove() {
          result.action = "remove";
        },
      }
    : null;

  const updatedPanel = {
    kind: "updated-panel",
    after(node) {
      result.pagination = node;
      result.action = "insert";
    },
  };

  const currentPanel = {
    replaceWith(node) {
      result.panel = node;
    },
  };

  const window = {
    location: {
      pathname: "/tickets",
      search: "?status=OUVERT&q=imprimante&page=2",
    },

    io() {
      return {
        on(event, handler) {
          listeners.set(event, handler);
        },
      };
    },

    async fetch(url) {
      result.url = url;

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
            if (selector === panelSelector) {
              return updatedPanel;
            }

            if (selector === paginationSelector) {
              return updatedPagination;
            }

            return null;
          },
        };
      }
    },
  };

  const document = {
    querySelector(selector) {
      if (selector === panelSelector) {
        return currentPanel;
      }

      if (selector === paginationSelector) {
        return currentPagination;
      }

      return null;
    },

    importNode(node) {
      return node;
    },
  };

  runInNewContext(source, { window, document });

  return {
    listeners,
    result,
    updatedPanel,
    updatedPagination,
  };
}

async function refresh(browser) {
  const handler = browser.listeners.get("ticket:created");

  assert.equal(typeof handler, "function");

  await handler();

  assert.equal(
    browser.result.url,
    "/tickets?status=OUVERT&q=imprimante&page=2"
  );

  assert.equal(browser.result.panel, browser.updatedPanel);
}

test("Temps réel : remplace les liens de pagination", async () => {
  const browser = createBrowser("nav", "nav");

  await refresh(browser);

  assert.equal(browser.result.action, "replace");
  assert.equal(
    browser.result.pagination,
    browser.updatedPagination
  );
});

test("Temps réel : insère une pagination devenue nécessaire", async () => {
  const browser = createBrowser(null, "nav");

  await refresh(browser);

  assert.equal(browser.result.action, "insert");
  assert.equal(
    browser.result.pagination,
    browser.updatedPagination
  );
});

test("Temps réel : retire une pagination devenue inutile", async () => {
  const browser = createBrowser("nav", null);

  await refresh(browser);

  assert.equal(browser.result.action, "remove");
});

test("Temps réel : remplace une page inexistante", async () => {
  const browser = createBrowser("empty", "nav");

  await refresh(browser);

  assert.equal(browser.result.action, "replace");
  assert.equal(
    browser.result.pagination,
    browser.updatedPagination
  );
});
