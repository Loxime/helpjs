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
  deleteUserForAdmin,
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

test("ADMIN anonymise un compte sans supprimer ses tickets ni commentaires", async () => {
  await withManagementUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      const ticket = await prisma.ticket.create({
        data: {
          title: "Incident conservé",
          description: "Historique après suppression du compte",
          authorId: target.id,
        },
      });

      try {
        const comment = await prisma.comment.create({
          data: {
            content: "Commentaire conservé",
            authorId: target.id,
            ticketId: ticket.id,
          },
        });

        const result = await deleteUserForAdmin(admin, target.id);

        assert.deepEqual(result, { id: target.id });

        const stored = await prisma.user.findUnique({
          where: { id: target.id },
        });

        assert.ok(stored);
        assert.ok(stored.disabledAt instanceof Date);
        assert.ok(stored.anonymizedAt instanceof Date);

        assert.equal(stored.email, `deleted-${target.id}@deleted.invalid`);
        assert.notEqual(stored.email, target.email);
        assert.notEqual(
          stored.passwordHash,
          "hash-fictif-reserve-aux-tests"
        );
        assert.equal(stored.role, "USER");

        assert.equal(
          await findActiveUserById(target.id),
          null
        );

        const accounts = await listUsersForAdmin(admin);

        assert.equal(
          accounts.some((account) => account.id === target.id),
          false
        );

        const savedTicket = await prisma.ticket.findUnique({
          where: { id: ticket.id },
        });

        const savedComment = await prisma.comment.findUnique({
          where: { id: comment.id },
        });

        assert.equal(savedTicket.authorId, target.id);
        assert.equal(savedComment.authorId, target.id);
        assert.equal(savedComment.content, "Commentaire conservé");
      } finally {
        await prisma.comment.deleteMany({
          where: { ticketId: ticket.id },
        });

        await prisma.ticket.delete({
          where: { id: ticket.id },
        });
      }
    }
  );
});

test("ADMIN ne peut pas supprimer son propre compte", async () => {
  await withManagementUsers(["ADMIN"], async ([admin]) => {
    await assert.rejects(
      deleteUserForAdmin(admin, admin.id),
      hasStatus(409)
    );

    assert.ok(await findActiveUserById(admin.id));
  });
});

test("USER et TECH ne peuvent supprimer aucun compte", async () => {
  await withManagementUsers(
    ["USER", "TECH", "USER"],
    async ([owner, tech, target]) => {
      for (const actor of [owner, tech]) {
        await assert.rejects(
          deleteUserForAdmin(actor, target.id),
          hasStatus(403)
        );
      }

      assert.ok(await findActiveUserById(target.id));
    }
  );
});

test("Un rôle ADMIN falsifié ne permet pas la suppression", async () => {
  await withManagementUsers(
    ["USER", "USER"],
    async ([actor, target]) => {
      await assert.rejects(
        deleteUserForAdmin(
          { ...actor, role: "ADMIN" },
          target.id
        ),
        hasStatus(403)
      );

      assert.ok(await findActiveUserById(target.id));
    }
  );
});

test("La suppression valide strictement les identifiants", async () => {
  await withManagementUsers(["ADMIN"], async ([admin]) => {
    for (const id of [0, -1, "1", null, 2147483648]) {
      await assert.rejects(
        deleteUserForAdmin(admin, id),
        hasStatus(400)
      );
    }
  });
});

test("Un compte absent ou déjà supprimé ne peut être supprimé", async () => {
  await withManagementUsers(
    ["ADMIN", "USER"],
    async ([admin, target]) => {
      await assert.rejects(
        deleteUserForAdmin(admin, 2147483647),
        hasStatus(404)
      );

      await deleteUserForAdmin(admin, target.id);

      await assert.rejects(
        deleteUserForAdmin(admin, target.id),
        hasStatus(404)
      );
    }
  );
});

test("La suppression refuse un technicien encore assigné", async () => {
  await withManagementUsers(
    ["ADMIN", "TECH"],
    async ([admin, tech]) => {
      const ticket = await prisma.ticket.create({
        data: {
          title: "Incident attribué",
          description: "Suppression d'un technicien assigné",
          authorId: admin.id,
          technicianId: tech.id,
        },
      });

      try {
        await assert.rejects(
          deleteUserForAdmin(admin, tech.id),
          hasStatus(409)
        );

        assert.ok(await findActiveUserById(tech.id));
      } finally {
        await prisma.ticket.delete({
          where: { id: ticket.id },
        });
      }
    }
  );
});

test("Un agent assigné conserve ses droits techniques en devenant ADMIN", async () => {
  await withManagementUsers(["ADMIN", "TECH"], async ([admin, tech]) => {
    const ticket = await prisma.ticket.create({
      data: {
        title: "Ticket attribué",
        description: "Vérification de la promotion",
        authorId: admin.id,
        technicianId: tech.id,
      },
    });

    try {
      const promoted = await changeUserRole(admin, tech.id, "ADMIN");
      assert.equal(promoted.role, "ADMIN");
      await assert.rejects(changeUserRole(admin, tech.id, "USER"), hasStatus(409));
      await assert.rejects(deleteUserForAdmin(admin, tech.id), hasStatus(409));
      assert.equal((await findActiveUserById(tech.id)).role, "ADMIN");
    } finally {
      await prisma.ticket.delete({ where: { id: ticket.id } });
    }
  });
});
