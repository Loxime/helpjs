import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import request from "supertest";

import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { signToken } from "../src/services/auth.service.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db"
);

const origin = process.env.APP_ORIGIN
  ?? "http://127.0.0.1:3000";

const password = "MotDePasse!123";

after(async () => {
  await prisma.$disconnect();
});

async function withActor(role, callback) {
  const actor = await prisma.user.create({
    data: {
      email: `admin-create-${randomUUID()}@example.test`,
      passwordHash: "hash-fictif",
      role,
    },
  });

  try {
    await callback(actor);
  } finally {
    await prisma.user.delete({
      where: { id: actor.id },
    });
  }
}

function createAs(actor, body) {
  const call = request(app)
    .post("/api/admin/users")
    .set("Origin", origin)
    .send(body);

  return actor
    ? call.set("Cookie", `token=${signToken(actor)}`)
    : call;
}

test("ADMIN CREATE : authentification obligatoire", async () => {
  const response = await createAs(null, {
    email: "nouveau@example.test",
    password,
    role: "USER",
  });

  assert.equal(response.status, 401);
});

test("ADMIN CREATE : USER et TECH sont refusés", async () => {
  for (const role of ["USER", "TECH"]) {
    await withActor(role, async (actor) => {
      const response = await createAs(actor, {
        email: `blocked-${randomUUID()}@example.test`,
        password,
        role: "ADMIN",
      });

      assert.equal(response.status, 403);
    });
  }
});

test("ADMIN CREATE : les trois rôles sont créés et hachés", async () => {
  await withActor("ADMIN", async (admin) => {
    const ids = [];

    try {
      for (const role of ["USER", "TECH", "ADMIN"]) {
        const email = `Created-${randomUUID()}@Example.Test`;

        const response = await createAs(admin, {
          email: `  ${email}  `,
          password,
          role,
        });

        assert.equal(response.status, 201);
        assert.equal(response.body.email, email.toLowerCase());
        assert.equal(response.body.role, role);

        assert.deepEqual(
          Object.keys(response.body).sort(),
          ["email", "id", "role"]
        );

        ids.push(response.body.id);

        const stored = await prisma.user.findUniqueOrThrow({
          where: { id: response.body.id },
        });

        assert.equal(stored.role, role);
        assert.notEqual(stored.passwordHash, password);
        assert.equal(
          await bcrypt.compare(password, stored.passwordHash),
          true
        );
      }
    } finally {
      await prisma.user.deleteMany({
        where: { id: { in: ids } },
      });
    }
  });
});

test("ADMIN CREATE : les données invalides sont refusées", async () => {
  await withActor("ADMIN", async (admin) => {
    const email = `invalid-${randomUUID()}@example.test`;

    for (const body of [
      { email, password: "court", role: "USER" },
      { email, password: "é".repeat(37), role: "USER" },
      { email, password, role: "ROOT" },
      { email, password },
      { email: "invalide", password, role: "TECH" },
      { email, password, role: "USER", isAdmin: true },
    ]) {
      const response = await createAs(admin, body);

      assert.equal(response.status, 400);
    }

    assert.equal(
      await prisma.user.count({ where: { email } }),
      0
    );
  });
});

test("ADMIN CREATE : un e-mail déjà utilisé renvoie 409", async () => {
  await withActor("ADMIN", async (admin) => {
    const email = `duplicate-${randomUUID()}@example.test`;
    let createdId;

    try {
      const created = await createAs(admin, {
        email,
        password,
        role: "USER",
      });

      assert.equal(created.status, 201);
      createdId = created.body.id;

      const duplicate = await createAs(admin, {
        email: email.toUpperCase(),
        password,
        role: "TECH",
      });

      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.error, "Email déjà utilisé");
      assert.equal(
        await prisma.user.count({ where: { email } }),
        1
      );
    } finally {
      if (createdId) {
        await prisma.user.delete({
          where: { id: createdId },
        });
      }
    }
  });
});

test("ADMIN CREATE : un rôle JWT falsifié ne suffit pas", async () => {
  await withActor("USER", async (actor) => {
    const forged = { ...actor, role: "ADMIN" };

    const response = await createAs(forged, {
      email: `forged-${randomUUID()}@example.test`,
      password,
      role: "ADMIN",
    });

    assert.equal(response.status, 403);
  });
});

test("ADMIN CREATE : un ancien ADMIN perd le droit de créer", async () => {
  await withActor("ADMIN", async (actor) => {
    await prisma.user.update({
      where: { id: actor.id },
      data: { role: "USER" },
    });

    const response = await createAs(actor, {
      email: `revoked-${randomUUID()}@example.test`,
      password,
      role: "ADMIN",
    });

    assert.equal(response.status, 403);
  });
});
