import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
