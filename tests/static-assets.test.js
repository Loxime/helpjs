import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

import { app } from "../src/app.js";

test("GET /assets/css/common.css sert une feuille de style", async () => {
  const response = await request(app).get("/assets/css/common.css");

  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /text\/css/);
  assert.match(response.text, /--helpjs-text:/);
});

test("Une ressource statique inexistante retourne HTTP 404", async () => {
  const response = await request(app).get("/assets/css/introuvable.css");

  assert.equal(response.status, 404);
});

test("La page de connexion utilise le CSS partagé", async () => {
  const [page, stylesheet] = await Promise.all([
    request(app).get("/login"),
    request(app).get("/assets/css/common.css"),
  ]);

  assert.equal(page.status, 200);
  assert.equal(stylesheet.status, 200);

  assert.match(
    page.text,
    /<link rel="stylesheet" href="\/assets\/css\/common\.css">/
  );

  assert.match(page.text, /<body class="auth-page">/);
  assert.doesNotMatch(page.text, /<style>/);

  assert.match(stylesheet.text, /\.auth-page main\s*\{/);
  assert.match(stylesheet.text, /\.auth-page button\s*\{/);
});

test("La page d'inscription utilise le CSS partagé", async () => {
  const [page, stylesheet] = await Promise.all([
    request(app).get("/register"),
    request(app).get("/assets/css/common.css"),
  ]);

  assert.equal(page.status, 200);
  assert.equal(stylesheet.status, 200);

  assert.match(
    page.text,
    /<link rel="stylesheet" href="\/assets\/css\/common\.css">/
  );

  assert.match(
    page.text,
    /<body class="auth-page auth-page--register">/
  );

  assert.doesNotMatch(page.text, /<style>/);
  assert.match(stylesheet.text, /\.auth-page--register label\s*\{/);
  assert.match(stylesheet.text, /\.auth-page--register \.footer\s*\{/);
});

test("Les formulaires du détail partagent leurs styles de champs et boutons", async () => {
  const [common, detail] = await Promise.all([
    request(app).get("/assets/css/common.css"),
    request(app).get("/assets/css/ticket.css"),
  ]);

  assert.equal(common.status, 200);
  assert.equal(detail.status, 200);

  assert.ok(common.text.includes(
    ":is(#comment-form textarea, #status-form select, #assignment-form select)"
  ));

  assert.ok(common.text.includes(
    ":is(#comment-form, #status-form, #assignment-form) button {"
  ));

  assert.ok(common.text.includes(
    ":is(#comment-form, #status-form, #assignment-form) button:disabled"
  ));

  assert.doesNotMatch(
    detail.text,
    /background:\s*var\(--helpjs-primary\)/
  );

  assert.doesNotMatch(
    detail.text,
    /#(?:comment|status|assignment)-form button:disabled\s*\{/
  );
});
