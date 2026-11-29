import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const view = readFileSync(
  new URL("../src/views/admin-users.ejs", import.meta.url),
  "utf8"
);

const css = readFileSync(
  new URL("../src/public/css/ui-v2.css", import.meta.url),
  "utf8"
);

test("UI V2 : l'administration utilise la navigation commune", () => {
  assert.match(view, /href="\/assets\/css\/ui-v2\.css"/);
  assert.match(view, /<body class="helpjs-v2 admin-v2">/);
  assert.match(view, /<header class="app-sidebar">/);
  assert.match(view, /<nav class="sidebar-nav"/);
  assert.match(view, /href="\/admin\/users" aria-current="page"/);
});

test("UI V2 : actions administratives et responsive préservés", () => {
  assert.match(view, /delete-user-form/);
  assert.match(view, /account-count/);
  assert.match(view, /admin-feedback/);
  assert.match(css, /\.helpjs-v2\.admin-v2 \.delete-user-form button/);
  assert.match(css, /@media \(max-width: 640px\)/);
});
