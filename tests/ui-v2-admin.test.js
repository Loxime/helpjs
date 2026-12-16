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

test("UI V2 : les comptes deviennent des cartes sur mobile", () => {
  const marker = "/* Administration mobile — cartes utilisateur */";
  const start = css.indexOf(marker);
  const end = css.indexOf("/* Création de ticket — UI V2 */", start);

  assert.ok(start !== -1, "Styles mobiles introuvables");
  assert.ok(end > start, "Section CSS suivante introuvable");

  const mobile = css.slice(start, end);

  assert.match(mobile, /@media \(max-width: 640px\)/);
  assert.ok(mobile.includes("min-width: 0;"));
  assert.ok(mobile.includes("grid-template-columns: minmax(0, 1fr) auto;"));
  assert.ok(mobile.includes("grid-column: 1 / -1;"));
  assert.ok(mobile.includes(".role-form"));
  assert.ok(mobile.includes(".delete-user-form"));

  assert.doesNotMatch(mobile, /min-width:\s*700px/);

  // Les sélecteurs utilisés par les scripts restent présents.
  assert.match(view, /data-user-id=/);
  assert.match(view, /class="role-form"/);
  assert.match(view, /class="delete-user-form"/);
  assert.match(view, /class="badge role-label"/);
});

test("UI V2 : création de compte et SweetAlert2 présents", () => {
  assert.match(view, /id="show-create-user"/);
  assert.match(view, /id="create-user-panel"/);
  assert.match(view, /id="create-user-form"/);
  assert.match(view, /name="email"/);
  assert.match(view, /name="password"/);
  assert.match(view, /name="role"/);
  assert.match(view, /sweetalert2@11\.26\.26/);
  assert.match(view, /window\.Swal\.fire/);
  assert.doesNotMatch(view, /window\.confirm\(/);
  assert.match(css, /\.admin-create-fields/);
});
