import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = path => readFileSync(
  new URL(`../${path}`, import.meta.url),
  "utf8"
);

test("UI V2 : navigation avec icônes accessibles", () => {
  const sidebar = read("src/views/partials/sidebar.ejs");

  for (const icon of [
    "fa-ticket",
    "fa-plus",
    "fa-right-from-bracket",
  ]) {
    assert.ok(
      sidebar.includes(`fa-solid ${icon}`),
      `Icône manquante : ${icon}`
    );
  }

  assert.doesNotMatch(sidebar, /class="brand-mark"/);
  assert.match(sidebar, /aria-hidden="true"/);
});

test("UI V2 : le contenu principal est centré", () => {
  const css = read("src/public/css/ui-v2.css");

  const main = css.match(
    /\.helpjs-v2 main\s*\{([^}]*)\}/
  );

  const createMain = css.match(
    /\.helpjs-v2\.create-ticket-v2 main\s*\{([^}]*)\}/
  );

  assert.ok(main);
  assert.ok(createMain);

  assert.match(main[1], /margin:\s*0 auto/);
  assert.match(createMain[1], /margin:\s*0 auto/);
});

test("UI V2 : les pages de connexion sont centrées", () => {
  const css = read("src/public/css/common.css");

  assert.match(
    css,
    /\.auth-page h1\s*\{[^}]*text-align:\s*center/
  );

  assert.match(
    css,
    /\.auth-page main > p\s*\{[^}]*text-align:\s*center/
  );
});

test("UI V2 : les tirets cadratins ne sont plus affichés", () => {
  for (const name of [
    "login",
    "register",
    "tickets",
    "new-ticket",
    "ticket",
    "admin-users",
  ]) {
    const source = read(`src/views/${name}.ejs`);

    assert.equal(
      source.includes("\u2014"),
      false,
      `Caractère interdit dans ${name}.ejs`
    );
  }

  assert.equal(
    read("src/public/js/ticket-realtime.js").includes("\u2014"),
    false
  );
});
