import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const view = readFileSync(
  new URL("../src/views/admin-users.ejs", import.meta.url),
  "utf8"
);

const sidebar = readFileSync(
  new URL("../src/views/partials/sidebar.ejs", import.meta.url),
  "utf8"
);

const css = readFileSync(
  new URL("../src/public/css/ui-v2.css", import.meta.url),
  "utf8"
);

test("UI V2 : l'administration utilise la navigation commune", () => {
  assert.match(view, /href="\/assets\/css\/ui-v2\.css"/);
  assert.match(view, /<body class="helpjs-v2 admin-v2">/);
  assert.match(view, /include\("partials\/sidebar"/);
  assert.match(view, /activePage:\s*"admin"/);
  assert.match(sidebar, /<header class="app-sidebar">/);
  assert.match(sidebar, /<nav class="sidebar-nav"/);
  assert.match(sidebar, /activePage === "admin"/);
});

test("UI V2 : actions administratives et responsive préservés", () => {
  assert.match(view, /delete-user-form/);
  assert.match(view, /account-count/);
  assert.match(view, /admin-feedback/);
  assert.match(css, /\.helpjs-v2\.admin-v2 \.delete-user-form button/);
  assert.match(css, /@media \(max-width: 640px\)/);
});

test("UI V2 : la navigation partage la déconnexion", () => {
  assert.match(sidebar, /id="logout-form"/);
  assert.match(sidebar, /document\.querySelector\("#logout-form"\)/);
  assert.match(sidebar, /user\.role === "ADMIN"/);
});
