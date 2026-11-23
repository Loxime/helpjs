import { prisma } from "../db.js";

export async function findActiveUserById(id) {
  return prisma.user.findFirst({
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
      role: "TECH",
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
