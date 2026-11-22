import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";

import { prisma } from "../src/db.js";
import { loadUser, requireAuth } from "../src/middlewares/auth.js";
import { errorHandler } from "../src/middlewares/errors.js";
import { signToken } from "../src/services/auth.service.js";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db"
);

after(async () => {
  await prisma.$disconnect();
});

async function withUser(data, callback) {
  const user = await prisma.user.create({
    data: {
      email: `auth-${randomUUID()}@example.test`,
      passwordHash: "hash-fictif",
      ...data,
    },
  });

  try {
    await callback(user);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
}

async function runLoadUser(token) {
  const cleared = [];
  const req = { cookies: token ? { token } : {} };

  const res = {
    locals: {},
    clearCookie(name) {
      cleared.push(name);
    },
  };

  await new Promise((resolve, reject) => {
    try {
      Promise.resolve(
        loadUser(req, res, (error) => {
          if (error) reject(error);
          else resolve();
        })
      ).catch(reject);
    } catch (error) {
      reject(error);
    }
  });

  return { req, res, cleared };
}

test("Un JWT valide charge l'utilisateur depuis SQLite", async () => {
  await withUser({}, async (user) => {
    const token = signToken({
      id: user.id,
      email: "ancienne-adresse@example.test",
      role: "ADMIN",
    });

    const { req, res, cleared } = await runLoadUser(token);

    assert.deepEqual(req.user, {
      id: user.id,
      email: user.email,
      role: "USER",
    });

    assert.deepEqual(res.locals.user, req.user);
    assert.deepEqual(cleared, []);
    assert.equal("passwordHash" in req.user, false);
  });
});

test("Un JWT invalide est supprimé des cookies", async () => {
  const { req, res, cleared } = await runLoadUser("invalid-token");

  assert.equal(req.user, null);
  assert.equal(res.locals.user, null);
  assert.deepEqual(cleared, ["token"]);
});

test("Un compte désactivé est refusé malgré un JWT valide", async () => {
  await withUser({ disabledAt: new Date() }, async (user) => {
    const token = signToken({ id: user.id, role: "USER" });
    const { req, cleared } = await runLoadUser(token);

    assert.equal(req.user, null);
    assert.deepEqual(cleared, ["token"]);
  });
});

test("Un compte anonymisé est refusé malgré un JWT valide", async () => {
  await withUser({ anonymizedAt: new Date() }, async (user) => {
    const token = signToken({ id: user.id, role: "USER" });
    const { req, cleared } = await runLoadUser(token);

    assert.equal(req.user, null);
    assert.deepEqual(cleared, ["token"]);
  });
});

test("Un JWT associé à un compte inexistant est refusé", async () => {
  const token = signToken({ id: -1, role: "USER" });
  const { req, cleared } = await runLoadUser(token);

  assert.equal(req.user, null);
  assert.deepEqual(cleared, ["token"]);
});

test("Express refuse un compte désactivé via HTTP", async () => {
  await withUser({}, async (user) => {
    const app = express();

    app.use(cookieParser());
    app.use(loadUser);

    app.get("/api/identity", requireAuth, (req, res) => {
      res.json(req.user);
    });

    app.use(errorHandler);

    const token = signToken({ id: user.id, role: "ADMIN" });

    const active = await request(app)
      .get("/api/identity")
      .set("Cookie", `token=${token}`);

    assert.equal(active.status, 200);
    assert.equal(active.body.id, user.id);
    assert.equal(active.body.role, "USER");

    await prisma.user.update({
      where: { id: user.id },
      data: { disabledAt: new Date() },
    });

    const disabled = await request(app)
      .get("/api/identity")
      .set("Cookie", `token=${token}`);

    assert.equal(disabled.status, 401);
    assert.equal(disabled.body.error, "Connexion requise");
  });
});
