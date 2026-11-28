import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

assert.equal(
  process.env.DATABASE_URL,
  "file:/app/prisma/helpjs.test.db",
  "Une base SQLite de test isolée est obligatoire"
);

const { prisma } = await import("../../src/db.js");
const {
  findActiveUserById,
  listUsersForAdmin,
  changeUserRole,
} = await import(
  "../../src/services/users.service.js"
);

after(async () => {
  await prisma.$disconnect();
});

async function withTestUser(callback) {
  const user = await prisma.user.create({
    data: {
      email: `test-${randomUUID()}@example.test`,
      passwordHash: "hash-fictif-reserve-aux-tests",
    },
  });

  try {
    await callback(user);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
}

test("Un utilisateur actif peut être retrouvé", async () => {
  await withTestUser(async (user) => {
    const found = await findActiveUserById(user.id);

    assert.deepEqual(found, {
      id: user.id,
      email: user.email,
      role: "USER",
    });

    assert.equal("passwordHash" in found, false);
  });
});

test("Un utilisateur désactivé est refusé", async () => {
  await withTestUser(async (user) => {
    await prisma.user.update({
      where: { id: user.id },
      data: { disabledAt: new Date() },
    });

    const found = await findActiveUserById(user.id);

    assert.equal(found, null);
  });
});

test("Un utilisateur anonymisé est refusé", async () => {
  await withTestUser(async (user) => {
    await prisma.user.update({
      where: { id: user.id },
      data: { anonymizedAt: new Date() },
    });

    const found = await findActiveUserById(user.id);

    assert.equal(found, null);
  });
});

test("Un utilisateur inexistant retourne null", async () => {
  const found = await findActiveUserById(-1);

  assert.equal(found, null);
});

async function withManagementUsers(roles, callback) {
  const users = [];

  try {
    for (const role of roles) {
      const user = await prisma.user.create({
        data: {
          email: `managed-${randomUUID()}@example.test`,
          passwordHash: "hash-fictif-reserve-aux-tests",
          role,
        },
      });

      users.push(user);
    }

    await callback(users);
  } finally {
    await prisma.user.deleteMany({
      where: {
        id: { in: users.map((user) => user.id) },
      },
    });
  }
}

function hasStatus(status) {
  return (error) => {
    assert.equal(error.status, status);
    return true;
  };
}

test("ADMIN consulte les comptes actifs sans données sensibles", async () => {
  await withManagementUsers(
    ["ADMIN", "USER", "TECH"],
    async ([admin, owner, tech]) => {
      const users = await listUsersForAdmin(admin);
      const ids = users.map((user) => user.id);

      for (const user of [admin, owner, tech]) {
        assert.ok(ids.includes(user.id));
      }

      assert.ok(users.every((user) =>
        !("passwordHash" in user)
      ));

      assert.ok(users.every((user) =>
        Object.keys(user).sort().join(",") === "email,id,role"
      ));

      const emails = users.map((user) => user.email);

      assert.deepEqual(
        emails,
        [...emails].sort()
      );
    }
  );
});

test("USER et TECH ne peuvent pas administrer les comptes", async () => {
  await withManagementUsers(
    ["USER", "TECH"],
    async ([owner, tech]) => {
      for (const user of [owner, tech]) {
        await assert.rejects(
          listUsersForAdmin(user),
          hasStatus(403)
        );

        await assert.rejects(
          changeUserRole(user, owner.id, "ADMIN"),
          hasStatus(403)
        );
      }
    }
  );
});

test("Un rôle ADMIN falsifié ne donne aucun droit", async () => {
  await withManagementUsers(
    ["USER", "USER"],
    async ([owner, target]) => {
      const forged = { ...owner, role: "ADMIN" };

      await assert.rejects(
        listUsersForAdmin(forged),
        hasStatus(403)
      );

      await assert.rejects(
        changeUserRole(forged, target.id, "TECH"),
        hasStatus(403)
      );

      const unchanged = await findActiveUserById(target.id);

      assert.equal(unchanged.role, "USER");
    }
  );
});

test("ADMIN peut attribuer les trois rôles autorisés", async () => {
  await withManagementUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      for (const role of ["TECH", "ADMIN", "USER"]) {
        const updated = await changeUserRole(
          admin,
          target.id,
          role
        );

        assert.deepEqual(updated, {
          id: target.id,
          email: target.email,
          role,
        });

        const persisted = await findActiveUserById(target.id);

        assert.equal(persisted.role, role);
      }
    }
  );
});

test("ADMIN ne peut pas modifier son propre rôle", async () => {
  await withManagementUsers(
    ["ADMIN"],
    async ([admin]) => {
      await assert.rejects(
        changeUserRole(admin, admin.id, "USER"),
        hasStatus(409)
      );

      const persisted = await findActiveUserById(admin.id);

      assert.equal(persisted.role, "ADMIN");
    }
  );
});

test("La modification valide l'identifiant et le rôle", async () => {
  await withManagementUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      for (const id of [-1, 0, "1", 2147483648]) {
        await assert.rejects(
          changeUserRole(admin, id, "TECH"),
          hasStatus(400)
        );
      }

      for (const role of ["ROOT", "", null, 42]) {
        await assert.rejects(
          changeUserRole(admin, target.id, role),
          hasStatus(400)
        );
      }
    }
  );
});

test("Les comptes absents, désactivés ou anonymisés sont refusés", async () => {
  await withManagementUsers(
    ["ADMIN", "USER", "USER"],
    async ([admin, disabled, anonymized]) => {
      await prisma.user.update({
        where: { id: disabled.id },
        data: { disabledAt: new Date() },
      });

      await prisma.user.update({
        where: { id: anonymized.id },
        data: { anonymizedAt: new Date() },
      });

      for (const id of [
        disabled.id,
        anonymized.id,
        2147483647,
      ]) {
        await assert.rejects(
          changeUserRole(admin, id, "TECH"),
          hasStatus(404)
        );
      }

      const listed = await listUsersForAdmin(admin);

      assert.equal(
        listed.some((user) => user.id === disabled.id),
        false
      );

      assert.equal(
        listed.some((user) => user.id === anonymized.id),
        false
      );
    }
  );
});

test("Un ancien ADMIN ne conserve pas ses permissions", async () => {
  await withManagementUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      await prisma.user.update({
        where: { id: admin.id },
        data: { role: "USER" },
      });

      await assert.rejects(
        listUsersForAdmin(admin),
        hasStatus(403)
      );

      await assert.rejects(
        changeUserRole(admin, target.id, "TECH"),
        hasStatus(403)
      );
    }
  );
});

test("Un TECH assigné ne peut être rétrogradé sans désaffectation", async () => {
  await withManagementUsers(
    ["ADMIN", "TECH"],
    async ([admin, tech]) => {
      const ticket = await prisma.ticket.create({
        data: {
          title: "Ticket attribué",
          description: "Vérification du changement de rôle",
          authorId: admin.id,
          technicianId: tech.id,
        },
      });

      try {
        await assert.rejects(
          changeUserRole(admin, tech.id, "USER"),
          hasStatus(409)
        );

        const unchanged = await findActiveUserById(tech.id);

        assert.equal(unchanged.role, "TECH");
      } finally {
        await prisma.ticket.delete({
          where: { id: ticket.id },
        });
      }
    }
  );
});
