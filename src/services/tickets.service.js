import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";

function visibleTicketsFilter(user) {
  switch (user.role) {
    case "USER":
      return { authorId: user.id };

    case "TECH":
      return { technicianId: user.id };

    case "ADMIN":
      return {};

    default:
      throw new HttpError(403, "Accès interdit");
  }
}

export async function listVisibleTickets(user) {
  return prisma.ticket.findMany({
    where: visibleTicketsFilter(user),
    select: {
      id: true,
      title: true,
      description: true,
      priority: true,
      status: true,
      authorId: true,
      technicianId: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: [
      { createdAt: "desc" },
      { id: "desc" },
    ],
  });
}
