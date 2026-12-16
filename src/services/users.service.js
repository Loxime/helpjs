import { randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";

export async function findActiveUserById(id, db = prisma) {
  return db.user.findFirst({
    where: {
      id,
      disabledAt: null,
      anonymizedAt: null,
    },
    select: {
      id: true,
      email: true,
      role: true,
    },
  });
}


export async function listActiveTechnicians() {
  return prisma.user.findMany({
    where: {
      role: { in: ["TECH", "ADMIN"] },
      disabledAt: null,
      anonymizedAt: null,
    },
    select: {
      id: true,
      email: true,
    },
    orderBy: [
      { email: "asc" },
      { id: "asc" },
    ],
  });
}

const manageableRoles = new Set(["USER", "TECH", "ADMIN"]);

async function requireCurrentAdmin(actor, db = prisma) {
  if (!Number.isSafeInteger(actor?.id) || actor.id <= 0) {
    throw new HttpError(403, "Accès interdit");
  }

  const currentUser = await findActiveUserById(actor.id, db);

  if (currentUser?.role !== "ADMIN") {
    throw new HttpError(403, "Accès interdit");
  }

  return currentUser;
}

export async function listUsersForAdmin(actor) {
  await requireCurrentAdmin(actor);

  return prisma.user.findMany({
    where: {
      disabledAt: null,
      anonymizedAt: null,
    },
    select: {
      id: true,
      email: true,
      role: true,
    },
    orderBy: [
      { email: "asc" },
      { id: "asc" },
    ],
  });
}

export async function createUserForAdmin(actor, data) {
  await requireCurrentAdmin(actor);

  const passwordHash = await bcrypt.hash(data.password, 12);

  try {
    return await prisma.$transaction(async (tx) => {
      await requireCurrentAdmin(actor, tx);

      return tx.user.create({
        data: {
          email: data.email,
          passwordHash,
          role: data.role,
        },
        select: {
          id: true,
          email: true,
          role: true,
        },
      });
    });
  } catch (error) {
    if (error.code === "P2002") {
      throw new HttpError(409, "Email déjà utilisé");
    }

    throw error;
  }
}

export async function changeUserRole(actor, targetId, nextRole) {
  return prisma.$transaction(async (tx) => {
    const admin = await requireCurrentAdmin(actor, tx);

    if (
      !Number.isSafeInteger(targetId)
      || targetId <= 0
      || targetId > 2147483647
      || !manageableRoles.has(nextRole)
    ) {
      throw new HttpError(400, "Données invalides");
    }

    if (targetId === admin.id) {
      throw new HttpError(409, "Impossible de modifier son propre rôle");
    }

    const target = await findActiveUserById(targetId, tx);

    if (!target) {
      throw new HttpError(404, "Utilisateur introuvable");
    }

    if (target.role === nextRole) {
      return target;
    }

    if (nextRole === "USER" && target.role !== "USER") {
      const assignedTickets = await tx.ticket.count({
        where: { technicianId: targetId },
      });

      if (assignedTickets > 0) {
        throw new HttpError(
          409,
          "Désaffectez les tickets avant de modifier ce rôle"
        );
      }
    }

    const result = await tx.user.updateMany({
      where: {
        id: targetId,
        role: target.role,
        disabledAt: null,
        anonymizedAt: null,
        ...(nextRole === "USER" ? { assignedTickets: { none: {} } } : {}),
      },
      data: {
        role: nextRole,
      },
    });

    if (result.count !== 1) {
      throw new HttpError(409, "Compte modifié entre-temps");
    }

    return findActiveUserById(targetId, tx);
  });
}

export async function deleteUserForAdmin(actor, targetId) {
  return prisma.$transaction(async (tx) => {
    const admin = await requireCurrentAdmin(actor, tx);

    if (
      !Number.isSafeInteger(targetId)
      || targetId <= 0
      || targetId > 2147483647
    ) {
      throw new HttpError(400, "Identifiant invalide");
    }

    if (targetId === admin.id) {
      throw new HttpError(409, "Impossible de supprimer son propre compte");
    }

    const target = await findActiveUserById(targetId, tx);

    if (!target) {
      throw new HttpError(404, "Utilisateur introuvable");
    }

    const assignedTickets = await tx.ticket.count({
      where: { technicianId: targetId },
    });

    if (assignedTickets > 0) {
      throw new HttpError(
        409,
        "Désaffectez les tickets avant de supprimer ce compte"
      );
    }

    const deletedAt = new Date();

    const result = await tx.user.updateMany({
      where: {
        id: targetId,
        role: target.role,
        disabledAt: null,
        anonymizedAt: null,
        assignedTickets: { none: {} },
      },
      data: {
        email: `deleted-${targetId}@deleted.invalid`,
        passwordHash: randomBytes(32).toString("hex"),
        role: "USER",
        disabledAt: deletedAt,
        anonymizedAt: deletedAt,
      },
    });

    if (result.count !== 1) {
      throw new HttpError(409, "Compte modifié entre-temps");
    }

    return { id: targetId };
  });
}
