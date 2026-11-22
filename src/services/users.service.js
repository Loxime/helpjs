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
