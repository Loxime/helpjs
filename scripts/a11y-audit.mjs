import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const output = resolve("dist/site/accessibility");
const baseUrl = process.env.A11Y_BASE_URL ?? "http://127.0.0.1:3000";
const password = process.env.DEMO_PASSWORD;

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const profiles = [
  {
    name: "Desktop",
    options: {
      viewport: { width: 1440, height: 900 },
    },
  },
  {
    name: "Mobile",
    options: {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    },
  },
];

const accounts = [
  {
    role: "USER",
    email: "demo-user@helpjs.test",
  },
  {
    role: "TECH",
    email: "demo-tech@helpjs.test",
  },
  {
    role: "ADMIN",
    email: "demo-admin@helpjs.test",
  },
];

const results = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  tags,
  scans: [],
  failures: [],
};

const escape = (value) => String(value ?? "").replace(
  /[&<>"']/g,
  (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]
);

function recordFailure(profile, role, path, error) {
  const message = error instanceof Error
    ? error.message
    : String(error);

  results.failures.push({ profile, role, path, message });

  console.error(
    `[ERREUR] ${profile} | ${role} | ${path}: ${message}`
  );
}

async function openPage(page, path) {
  const url = new URL(path, baseUrl);
  const response = await page.goto(url.href, {
    waitUntil: "load",
    timeout: 30000,
  });

  if (
    !response?.ok() ||
    new URL(page.url()).origin !== url.origin ||
    new URL(page.url()).pathname !== url.pathname
  ) {
    throw new Error(
      `Page inattendue : ${page.url()} (${response?.status() ?? "?"})`
    );
  }
}

async function scan(page, profile, role, path) {
  try {
    await openPage(page, path);

    const analysis = await new AxeBuilder({ page })
      .withTags(tags)
      .analyze();

    results.scans.push({
      profile,
      role,
      path,
      url: page.url(),
      passes: analysis.passes.length,
      incomplete: analysis.incomplete.length,
      violations: analysis.violations,
    });

    console.log(
      `[AXE] ${profile} | ${role} | ${path} : `
      + `${analysis.violations.length} violation(s)`
    );
  } catch (error) {
    recordFailure(profile, role, path, error);
  }
}

async function login(page, account) {
  await openPage(page, "/login");

  await page.locator("#email").fill(account.email);
  await page.locator("#password").fill(password);

  await Promise.all([
    page.waitForURL(new URL("/tickets", baseUrl).href),
    page.locator('#login-form button[type="submit"]').click(),
  ]);
}

async function findTicket(page) {
  await openPage(page, "/tickets");

  const links = await page
    .locator('a[href^="/tickets/"]')
    .evaluateAll((anchors) =>
      anchors.map((anchor) => anchor.getAttribute("href"))
    );

  const link = links.find((href) =>
    /^\/tickets\/\d+(?:\?|$)/.test(href)
  );

  if (!link) {
    throw new Error("Aucun ticket de démonstration accessible");
  }

  return new URL(link, baseUrl).pathname;
}

async function auditPublic(browser, profile) {
  const context = await browser.newContext(profile.options);

  try {
    const page = await context.newPage();

    for (const path of ["/login", "/register"]) {
      await scan(page, profile.name, "PUBLIC", path);
    }
  } finally {
    await context.close();
  }
}

async function auditAccount(browser, profile, account) {
  const context = await browser.newContext(profile.options);

  try {
    const page = await context.newPage();

    await login(page, account);

    await scan(page, profile.name, account.role, "/tickets");

    await scan(
      page,
      profile.name,
      account.role,
      "/tickets/new"
    );

    try {
      const ticket = await findTicket(page);
      await scan(page, profile.name, account.role, ticket);
    } catch (error) {
      recordFailure(
        profile.name,
        account.role,
        "/tickets/:id",
        error
      );
    }

    if (account.role === "ADMIN") {
      await scan(
        page,
        profile.name,
        account.role,
        "/admin/users"
      );
    }
  } catch (error) {
    recordFailure(profile.name, account.role, "Session", error);
  } finally {
    await context.close();
  }
}

function renderViolation(violation) {
  return `
    <details>
      <summary>
        ${escape(violation.id)} —
        ${escape(violation.impact)}
        (${violation.nodes.length} élément(s))
      </summary>

      <p>${escape(violation.help)}</p>

      <ul>
        ${violation.nodes.map((node) => `
          <li>
            <code>${escape(node.target.join(" > "))}</code>
            <p>${escape(node.failureSummary)}</p>
          </li>
        `).join("")}
      </ul>
    </details>
  `;
}

function renderScan(scan) {
  return `
    <section>
      <h2>
        ${escape(scan.profile)} ·
        ${escape(scan.role)} ·
        ${escape(scan.path)}
      </h2>

      <p class="${scan.violations.length ? "failed" : "passed"}">
        ${scan.violations.length} violation(s) ·
        ${scan.passes} règles réussies ·
        ${scan.incomplete} à vérifier manuellement
      </p>

      ${scan.violations.map(renderViolation).join("")}
    </section>
  `;
}

function writeReports() {
  mkdirSync(output, { recursive: true });

  const violations = results.scans.reduce(
    (sum, scan) => sum + scan.violations.length,
    0
  );

  writeFileSync(
    resolve(output, "results.json"),
    JSON.stringify(results, null, 2)
  );

  writeFileSync(resolve(output, "index.html"), `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Helpjs · Accessibilité</title>
  <style>
    body {
      max-width: 1000px;
      margin: auto;
      padding: 32px 20px;
      font: 16px/1.6 system-ui, sans-serif;
      color: #142235;
      background: #f4f6fb;
    }
    section {
      background: white;
      border: 1px solid #dce3ed;
      border-radius: 12px;
      padding: 20px;
      margin: 20px 0;
      overflow-wrap: anywhere;
    }
    a { color: #184ea1; }
    .passed { color: #166534; }
    .failed { color: #991b1b; }
    details {
      padding: 12px 0;
      border-top: 1px solid #dce3ed;
    }
    summary { cursor: pointer; font-weight: 600; }
  </style>
</head>
<body>
  <a href="../">Retour au tableau de bord qualité</a>

  <h1>Audit d'accessibilité</h1>
  <p>axe-core · Playwright · WCAG 2.1 A et AA</p>

  <section>
    <h2>Synthèse</h2>
    <ul>
      <li>${results.scans.length} scans réalisés</li>
      <li>${violations} violations détectées</li>
      <li>${results.failures.length} échecs techniques</li>
    </ul>
    <p>${escape(results.generatedAt)}</p>
    <a href="./results.json">Résultats JSON</a>
  </section>

  ${results.failures.length ? `
    <section>
      <h2>Échecs techniques</h2>
      <ul>
        ${results.failures.map((failure) => `
          <li>
            ${escape(failure.profile)} ·
            ${escape(failure.role)} ·
            ${escape(failure.path)} :
            ${escape(failure.message)}
          </li>
        `).join("")}
      </ul>
    </section>
  ` : ""}

  ${results.scans.map(renderScan).join("")}

  <p>
    Cet audit automatisé ne constitue pas une certification
    d'accessibilité.
  </p>
</body>
</html>`);

  console.log(
    `Rapport généré : ${results.scans.length} scans, `
    + `${violations} violations, `
    + `${results.failures.length} échecs techniques.`
  );

  if (violations || results.failures.length) {
    process.exitCode = 1;
  }
}

async function main() {
  let browser;

  try {
    const url = new URL(baseUrl);

    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(url.hostname)
    ) {
      throw new Error("L'audit doit cibler un environnement local isolé");
    }

    if (!password) {
      throw new Error("DEMO_PASSWORD est obligatoire");
    }

    browser = await chromium.launch();

    for (const profile of profiles) {
      await auditPublic(browser, profile);

      for (const account of accounts) {
        await auditAccount(browser, profile, account);
      }
    }
  } catch (error) {
    recordFailure("GLOBAL", "SYSTEM", "Initialisation", error);
  } finally {
    try {
      await browser?.close();
    } finally {
      writeReports();
    }
  }
}

await main();
