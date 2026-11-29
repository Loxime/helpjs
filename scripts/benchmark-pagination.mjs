import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client.ts";

const projectDir = fileURLToPath(new URL("../", import.meta.url));
const tempDir = await mkdtemp(join(tmpdir(), "helpjs-pagination-"));
const databaseUrl = `file:${join(tempDir, "benchmark.db")}`;
const previousUrl = process.env.DATABASE_URL;

const pageSize = 20;
const ticketCount = 997;

const priorityRanks = {
  HAUTE: 0,
  NORMALE: 1,
  BASSE: 2,
};

let client;
let defaultClient;
let sqlQueries = 0;

function recentFirst(a, b) {
  return b.createdAt - a.createdAt || b.id - a.id;
}

function technicianFirst(a, b) {
  const assignedA = a.technicianId === null ? 0 : 1;
  const assignedB = b.technicianId === null ? 0 : 1;

  return assignedA - assignedB
    || priorityRanks[a.priority] - priorityRanks[b.priority]
    || recentFirst(a, b);
}

async function seedDatabase(db) {
  async function createUser(name, role) {
    return db.user.create({
      data: {
        email: `benchmark-${name}@example.test`,
        passwordHash: "benchmark-only-not-a-login",
        role,
      },
    });
  }

  const owner = await createUser("owner", "USER");
  const other = await createUser("other", "USER");
  const tech = await createUser("tech", "TECH");
  const admin = await createUser("admin", "ADMIN");

  const priorities = ["BASSE", "NORMALE", "HAUTE"];
  const statuses = ["OUVERT", "EN_COURS", "RESOLU", "FERME"];

  for (let start = 0; start < ticketCount; start += 200) {
    const batch = [];

    for (
      let i = start;
      i < Math.min(start + 200, ticketCount);
      i++
    ) {
      batch.push({
        title: `${i % 7 === 0 ? "Imprimante" : "Réseau"} benchmark ${i}`,
        description: `Incident de test ${i}`,
        priority: priorities[i % priorities.length],
        status: statuses[i % statuses.length],
        authorId: i % 2 === 0 ? owner.id : other.id,
        technicianId: i % 5 === 0 ? null : tech.id,
        createdAt: new Date(
          Date.UTC(2026, 10, 1) + Math.floor(i / 3) * 60_000
        ),
      });
    }

    const created = await db.ticket.createMany({ data: batch });
    assert.equal(created.count, batch.length);
  }

  return { owner, other, tech, admin };
}

function measuredDatabase(db) {
  const operations = {
    count: 0,
    findMany: 0,
    maxTake: 0,
  };

  return {
    operations,
    proxy: {
      ticket: {
        count(args) {
          operations.count++;
          return db.ticket.count(args);
        },

        findMany(args) {
          operations.findMany++;
          operations.maxTake = Math.max(
            operations.maxTake,
            args.take ?? Infinity
          );

          assert.ok(
            args.take > 0 && args.take <= pageSize,
            "La requête dépasse la taille de page"
          );

          return db.ticket.findMany(args);
        },
      },
    },
  };
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? 0;
}

async function verifyScenario(
  name,
  user,
  options,
  expected,
  listPage,
  db
) {
  const { operations, proxy } = measuredDatabase(db);

  const expectedPages = Math.ceil(expected.length / pageSize);
  const found = [];
  const durations = [];

  const sqlBefore = sqlQueries;
  const started = performance.now();

  for (let page = 1; page <= expectedPages; page++) {
    const pageStarted = performance.now();

    const result = await listPage(
      user,
      { ...options, page, pageSize },
      proxy
    );

    durations.push(performance.now() - pageStarted);

    assert.equal(result.total, expected.length, `${name}: total`);
    assert.equal(result.page, page, `${name}: page`);
    assert.equal(
      result.totalPages,
      expectedPages,
      `${name}: totalPages`
    );
    assert.equal(result.pageSize, pageSize);
    assert.ok(result.tickets.length <= pageSize);

    for (const ticket of result.tickets) {
      assert.equal(typeof ticket.commentCount, "number");
      assert.ok(!("_count" in ticket));

      found.push(ticket.id);
    }
  }

  assert.equal(
    found.length,
    expected.length,
    `${name}: exhaustivité`
  );

  const expectedIds = expected.map((row) => row.id);

  for (let i = 0; i < expectedIds.length; i++) {
    assert.equal(
      found[i],
      expectedIds[i],
      `${name}: ordre incorrect à l'index ${i}`
    );
  }

  const findManyBefore = operations.findMany;

  const outside = await listPage(
    user,
    { ...options, page: expectedPages + 1, pageSize },
    proxy
  );

  assert.equal(outside.tickets.length, 0);
  assert.equal(operations.findMany, findManyBefore);

  const elapsed = performance.now() - started;

  console.log(
    `${name}: ${expected.length} tickets, ${expectedPages} pages, `
    + `${elapsed.toFixed(1)} ms, `
    + `p95=${percentile(durations, 0.95).toFixed(1)} ms/page, `
    + `${operations.count} count, `
    + `${operations.findMany} findMany, `
    + `max take=${operations.maxTake}, `
    + `SQL=${sqlQueries - sqlBefore}`
  );
}

try {
  console.log(`Base isolée : ${databaseUrl}`);

  try {
    execFileSync(
      "./node_modules/.bin/prisma",
      ["migrate", "deploy"],
      {
        cwd: projectDir,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
        },
        stdio: "pipe",
        timeout: 120_000,
      }
    );
  } catch (error) {
    console.error(error.stderr?.toString() ?? error.message);
    throw error;
  }

  process.env.DATABASE_URL = databaseUrl;

  const { listVisibleTicketsPage } = await import(
    "../src/services/tickets.service.js"
  );

  ({ prisma: defaultClient } = await import("../src/db.js"));

  client = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: databaseUrl }),
    log: [{ level: "query", emit: "event" }],
  });

  client.$on("query", () => {
    sqlQueries++;
  });

  const users = await seedDatabase(client);

  // Chargement complet uniquement pour construire la référence
  // de vérification, jamais dans le service paginé.
  const rows = await client.ticket.findMany({
    select: {
      id: true,
      authorId: true,
      technicianId: true,
      priority: true,
      status: true,
      title: true,
      createdAt: true,
    },
  });

  assert.equal(rows.length, ticketCount);

  await verifyScenario(
    "TECH tous",
    users.tech,
    {},
    [...rows].sort(technicianFirst),
    listVisibleTicketsPage,
    client
  );

  await verifyScenario(
    "ADMIN tous",
    users.admin,
    {},
    [...rows].sort(recentFirst),
    listVisibleTicketsPage,
    client
  );

  await verifyScenario(
    "USER permissions",
    users.owner,
    {},
    rows
      .filter((row) => row.authorId === users.owner.id)
      .sort(recentFirst),
    listVisibleTicketsPage,
    client
  );

  await verifyScenario(
    "TECH recherche + statut",
    users.tech,
    {
      q: "imprimante",
      status: "OUVERT",
    },
    rows
      .filter(
        (row) =>
          row.status === "OUVERT"
          && row.title.includes("Imprimante")
      )
      .sort(technicianFirst),
    listVisibleTicketsPage,
    client
  );

  console.log(
    "VALIDÉ : tri, pagination, permissions, recherche "
    + "et pages hors limites."
  );
} finally {
  try {
    if (client) await client.$disconnect();
    if (defaultClient) await defaultClient.$disconnect();
  } finally {
    if (previousUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousUrl;
    }

    await rm(tempDir, {
      recursive: true,
      force: true,
    });

    console.log("Base temporaire supprimée.");
  }
}
