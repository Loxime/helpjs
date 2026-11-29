import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const view = readFileSync(
  new URL("../src/views/ticket.ejs", import.meta.url),
  "utf8"
);

const css = readFileSync(
  new URL("../src/public/css/ui-v2.css", import.meta.url),
  "utf8"
);

const script = Array.from(
  view.matchAll(/<script>(.*?)<\/script>/gs),
  (match) => match[1]
).find((content) => content.includes('searchParams.getAll("q")'));

function navigate(search) {
  assert.ok(script, "Script de navigation introuvable");

  const backLink = {
    href: "/tickets?status=OUVERT",
  };

  const nextPageLink = {
    href: "/tickets/12?cursor=25&status=OUVERT",
  };

  const elements = {
    "#back-to-tickets": backLink,
    ".next-page": nextPageLink,
  };

  runInNewContext(script, {
    document: {
      querySelector(selector) {
        return elements[selector] ?? null;
      },
    },
    window: {
      location: {
        search,
        href: `http://localhost/tickets/12${search}`,
      },
    },
    URL,
    URLSearchParams,
  });

  return { backLink, nextPageLink };
}

test("Pagination : conserve recherche, statut et page", () => {
  const { backLink, nextPageLink } = navigate(
    "?status=OUVERT&q=imprimante&page=2"
  );

  assert.equal(
    backLink.href,
    "/tickets?status=OUVERT&q=imprimante&page=2"
  );

  assert.equal(
    nextPageLink.href,
    "/tickets/12?cursor=25&status=OUVERT&q=imprimante&page=2"
  );
});

test("Pagination : conserve la page sans recherche", () => {
  const { backLink } = navigate("?status=OUVERT&page=3");

  assert.equal(
    backLink.href,
    "/tickets?status=OUVERT&page=3"
  );
});

test("Pagination : ignore les pages invalides", () => {
  for (const page of ["0", "01", "-1", "abc", "99999999999"]) {
    const { backLink } = navigate(`?page=${page}`);

    assert.equal(backLink.href, "/tickets?status=OUVERT");
  }
});

test("Pagination : styles mobiles présents", () => {
  const section = css.slice(
    css.indexOf("/* Pagination des tickets — UI V2 */")
  );

  assert.match(section, /\.ticket-pagination/);
  assert.match(section, /@media \(max-width: 640px\)/);
  assert.match(section, /focus-visible/);
});
