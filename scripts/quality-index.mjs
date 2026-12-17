import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

const site = resolve("dist/site");
mkdirSync(site, { recursive: true });

let tests = [];

if (existsSync("allure-results")) {
  tests = readdirSync("allure-results")
    .filter((name) => name.endsWith("-result.json"))
    .map((name) => {
      try {
        return JSON.parse(
          readFileSync(resolve("allure-results", name), "utf8")
        );
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const passed = tests.filter((test) => test.status === "passed").length;
const broken = tests.filter((test) =>
  ["failed", "broken"].includes(test.status)
).length;

let accessibility = { scans: [], failures: [] };

try {
  accessibility = JSON.parse(
    readFileSync(
      resolve(site, "accessibility/results.json"),
      "utf8"
    )
  );
} catch {
  // L'audit peut ne pas avoir démarré.
}

const violations = accessibility.scans.reduce(
  (sum, scan) => sum + scan.violations.length,
  0
);

const esc = (value) => String(value ?? "").replace(
  /[&<>"']/g,
  (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]
);

const hasAllure = existsSync(resolve(site, "allure/index.html"));
const hasAxe = existsSync(resolve(site, "accessibility/index.html"));

const indicators = [
  ["Tests Node.js", process.env.UNIT_OUTCOME ?? "inconnu"],
  ["Dépendances", process.env.AUDIT_OUTCOME ?? "inconnu"],
  ["Analyse axe-core", process.env.AXE_OUTCOME ?? "inconnu"],
  ["Rapport Allure", process.env.ALLURE_OUTCOME ?? "inconnu"],
];

const sha = process.env.GITHUB_SHA ?? "local";
const run = process.env.GITHUB_RUN_ID;
const repository = process.env.GITHUB_REPOSITORY ?? "Loxime/helpjs";

const runLink = run
  ? `https://github.com/${encodeURI(repository)}/actions/runs/${encodeURIComponent(run)}`
  : "";

const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Helpjs · Qualité logicielle</title>
  <style>
    :root {
      font: 16px/1.6 system-ui, sans-serif;
      color: #142235;
      background: #f4f6fb;
    }
    * { box-sizing: border-box; }
    body { max-width: 1000px; margin: auto; padding: 40px 20px; }
    a { color: #184ea1; }
    h1 { margin-bottom: 0; }
    .subtitle, .muted { color: #52657f; }
    .metrics, .reports {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 16px;
      margin: 26px 0;
    }
    .card {
      background: white;
      border: 1px solid #dce3ed;
      border-radius: 14px;
      padding: 22px;
    }
    .card strong { display: block; font-size: 1.75rem; }
    .status {
      border-top: 1px solid #dae2ee;
      padding: 10px 0;
      display: flex;
      justify-content: space-between;
      gap: 12px;
    }
    .status span:last-child { font-weight: 700; }
    .report { display: block; text-decoration: none; }
    .report h2 { color: #142235; }
    .notice { font-size: .9rem; }
  </style>
</head>
<body>
  <h1>Helpjs · Tableau de bord qualité</h1>
  <p class="subtitle">
    Commit ${esc(sha.slice(0, 12))} · ${esc(new Date().toISOString())}
  </p>

  <div class="metrics">
    <div class="card"><strong>${tests.length}</strong>tests enregistrés dans Allure</div>
    <div class="card"><strong>${passed}</strong>tests réussis</div>
    <div class="card"><strong>${broken}</strong>tests en échec</div>
    <div class="card"><strong>${violations}</strong>règles axe en échec (par écran)</div>
  </div>

  <div class="card">
    <h2>Exécution GitHub Actions</h2>
    ${indicators.map(([label, status]) => `
      <div class="status">
        <span>${esc(label)}</span>
        <span>${esc(status)}</span>
      </div>
    `).join("")}
    ${runLink ? `<p><a href="${esc(runLink)}">Voir les logs et artefacts du workflow</a></p>` : ""}
  </div>

  <div class="reports">
    <a class="card report" href="${hasAllure ? "./allure/" : "#"}">
      <h2>Allure Report 3</h2>
      <p class="muted">
        ${hasAllure
          ? "Détails des tests unitaires, d'intégration et HTTP."
          : "Rapport indisponible sur cette exécution."}
      </p>
    </a>
    <a class="card report" href="${hasAxe ? "./accessibility/" : "#"}">
      <h2>axe-core / Playwright</h2>
      <p class="muted">
        ${hasAxe
          ? `${accessibility.scans.length} scans · WCAG A et AA · desktop et mobile.`
          : "Rapport indisponible sur cette exécution."}
      </p>
    </a>
  </div>

  <p class="muted notice">
    Les métriques reflètent les contrôles automatisés,
    et ne constituent pas une certification d'accessibilité.
  </p>
</body>
</html>`;

writeFileSync(resolve(site, "index.html"), html);

console.log(
  `Tableau de bord créé : ${tests.length} tests, `
  + `${accessibility.scans.length} scans axe.`
);
