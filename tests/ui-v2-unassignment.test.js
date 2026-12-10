import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

const view = readFileSync(
  new URL("../src/views/ticket.ejs", import.meta.url),
  "utf8"
);

test("ADMIN peut sélectionner Non assigné", () => {
  const select = view.match(
    /<select\b[^>]*\bid="assignment-technician"[^>]*>/s
  )?.[0];

  assert.ok(select, "Sélecteur d'affectation introuvable");
  assert.doesNotMatch(select, /\brequired\b/);

  assert.match(
    view,
    /<option value=""[^\r\n]*>Non assigné<\/option>/
  );
});

test("Les formulaires de prise en charge et d'affectation sont tous deux initialisés", () => {
  const script = [...view.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(match => match[1])
    .find(source => source.includes('document.querySelector("#claim-form")'));
  assert.ok(script);
  const handlers = new Map();
  const forms = new Map(["#assignment-form", "#claim-form"].map(id => [id, {
    querySelector: () => ({}),
    addEventListener(event, handler) {
      assert.equal(event, "submit");
      handlers.set(id, handler);
    },
  }]));
  runInNewContext(script, { document: { querySelector: selector => forms.get(selector) } });
  assert.equal(typeof handlers.get("#assignment-form"), "function");
  assert.equal(typeof handlers.get("#claim-form"), "function");
});
