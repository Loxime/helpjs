import assert from "node:assert/strict";
import { test } from "node:test";

import {
  listVisibleTicketsPage,
} from "../src/services/tickets.service.js";

function ticket(
  id,
  priority,
  technicianId,
  authorId = 1,
  title = `Ticket ${id}`
) {
  return {
    id,
    title,
    description: `Description ${id}`,
    priority,
    status: "OUVERT",
    technicianId,
    authorId,
    createdAt: new Date(Date.UTC(2026, 10, id)),
    updatedAt: new Date(Date.UTC(2026, 10, id)),
    _count: { comments: id },
  };
}

const records = [
  ticket(1, "BASSE", null, 1, "Imprimante en panne"),
  ticket(2, "HAUTE", null, 2, "Imprimante indisponible"),
  ticket(3, "NORMALE", null, 1),
  ticket(4, "HAUTE", 8, 2),
  ticket(5, "NORMALE", 8, 1),
  ticket(6, "BASSE", 8, 2),
  ticket(7, "HAUTE", null, 2),
  ticket(8, "BASSE", null, 1),
];

function matchesWhere(record, where) {
  return Object.entries(where).every(([field, value]) => {
    if (field === "OR") {
      return value.some((condition) => matchesWhere(record, condition));
    }

    if (value !== null && typeof value === "object") {
      if ("not" in value) {
        return record[field] !== value.not;
      }

      if ("contains" in value) {
        return record[field]
          .toLowerCase()
          .includes(value.contains.toLowerCase());
      }
    }

    return record[field] === value;
  });
}

function createDatabase(data = records) {
  const calls = [];

  const db = {
    ticket: {
      async count({ where }) {
        calls.push({ operation: "count", where });

        return data.filter((row) => matchesWhere(row, where)).length;
      },

      async findMany({ where, skip = 0, take, orderBy }) {
        calls.push({
          operation: "findMany",
          where,
          skip,
          take,
        });

        assert.deepEqual(orderBy, [
          { createdAt: "desc" },
          { id: "desc" },
        ]);

        return data
          .filter((row) => matchesWhere(row, where))
          .sort((left, right) =>
            right.createdAt - left.createdAt || right.id - left.id
          )
          .slice(skip, skip + take);
      },
    },
  };

  return { db, calls };
}

test("Pagination TECH : conserve les six groupes métier", async () => {
  const { db, calls } = createDatabase();
  const user = { id: 8, role: "TECH" };

  const pages = [];

  for (const page of [1, 2, 3]) {
    pages.push(
      await listVisibleTicketsPage(
        user,
        { page, pageSize: 3 },
        db
      )
    );
  }

  assert.deepEqual(
    pages.map((result) => result.tickets.map((row) => row.id)),
    [
      [7, 2, 3],
      [8, 1, 4],
      [5, 6],
    ]
  );

  for (const result of pages) {
    assert.equal(result.total, 8);
    assert.equal(result.totalPages, 3);
    assert.equal(result.pageSize, 3);
  }

  assert.ok(
    calls
      .filter((call) => call.operation === "findMany")
      .every((call) => call.take <= 3)
  );

  assert.equal(pages[0].tickets[0].commentCount, 7);
  assert.ok(!("_count" in pages[0].tickets[0]));
});

test("Pagination USER : permissions, statut et recherche", async () => {
  const { db } = createDatabase();

  const result = await listVisibleTicketsPage(
    { id: 1, role: "USER" },
    {
      status: "OUVERT",
      q: "imprimante",
      page: 1,
      pageSize: 20,
    },
    db
  );

  assert.deepEqual(result.tickets.map((row) => row.id), [1]);
  assert.equal(result.total, 1);
  assert.equal(result.totalPages, 1);
});

test("Pagination ADMIN : ordre chronologique conservé", async () => {
  const { db, calls } = createDatabase();

  const result = await listVisibleTicketsPage(
    { id: 9, role: "ADMIN" },
    { page: 2, pageSize: 3 },
    db
  );

  assert.deepEqual(
    result.tickets.map((row) => row.id),
    [5, 4, 3]
  );

  assert.equal(result.total, 8);
  assert.equal(result.totalPages, 3);

  assert.equal(
    calls.filter((call) => call.operation === "count").length,
    1
  );
});

test("Pagination : résultats vides", async () => {
  const { db } = createDatabase();

  const result = await listVisibleTicketsPage(
    { id: 9, role: "ADMIN" },
    { q: "introuvable" },
    db
  );

  assert.deepEqual(result.tickets, []);
  assert.equal(result.total, 0);
  assert.equal(result.totalPages, 0);
});

test("Pagination : page hors limites sans chargement inutile", async () => {
  const { db, calls } = createDatabase();

  const result = await listVisibleTicketsPage(
    { id: 8, role: "TECH" },
    { page: 100, pageSize: 3 },
    db
  );

  assert.deepEqual(result.tickets, []);
  assert.equal(result.total, 8);

  assert.equal(
    calls.filter((call) => call.operation === "findMany").length,
    0
  );
});

test("Pagination : refuse les paramètres invalides", async () => {
  const { db, calls } = createDatabase();

  for (const options of [
    { page: 0 },
    { page: -1 },
    { page: 1.5 },
    { pageSize: 0 },
    { pageSize: 101 },
    { page: Number.MAX_SAFE_INTEGER, pageSize: 100 },
  ]) {
    await assert.rejects(
      listVisibleTicketsPage(
        { id: 9, role: "ADMIN" },
        options,
        db
      ),
      { status: 400 }
    );
  }

  assert.equal(calls.length, 0);
});
