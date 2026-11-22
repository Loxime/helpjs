import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";

const ticketSelect = {
  id: true,
  title: true,
  description: true,
  priority: true,
  status: true,
  authorId: true,
  technicianId: true,
  createdAt: true,
  updatedAt: true,
};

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
    select: ticketSelect,
    orderBy: [
      { createdAt: "desc" },
      { id: "desc" },
    ],
  });
}

export async function createTicket(user, data) {
  return prisma.ticket.create({
    data: {
      title: data.title,
      description: data.description,
      authorId: user.id,
      ...(data.priority ? { priority: data.priority } : {}),
    },
    select: ticketSelect,
  });
}

export async function getVisibleTicketById(user, id) {
  return prisma.ticket.findFirst({
    where: {
      id,
      ...visibleTicketsFilter(user),
    },
    select: ticketSelect,
  });
}

export async function assignTicket(user, ticketId, technicianId) {
  if (user.role !== "ADMIN") {
    throw new HttpError(403, "Accès interdit");
  }

  if (technicianId !== null) {
    const technician = await prisma.user.findFirst({
      where: {
        id: technicianId,
        role: "TECH",
        disabledAt: null,
        anonymizedAt: null,
      },
      select: { id: true },
    });

    if (!technician) {
      throw new HttpError(400, "Technicien invalide");
    }
  }

  try {
    return await prisma.ticket.update({
      where: { id: ticketId },
      data: { technicianId },
      select: ticketSelect,
    });
  } catch (error) {
    if (error.code === "P2025") {
      throw new HttpError(404, "Ticket introuvable");
    }

    throw error;
  }
}
