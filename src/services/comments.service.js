import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";
import { getVisibleTicketById } from "./tickets.service.js";

const commentSelect = {
  id: true,
  content: true,
  authorId: true,
  ticketId: true,
  createdAt: true,
};

async function requireVisibleTicket(user, ticketId) {
  const ticket = await getVisibleTicketById(user, ticketId);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  return ticket;
}

export async function listTicketComments(user, ticketId) {
  await requireVisibleTicket(user, ticketId);

  return prisma.comment.findMany({
    where: { ticketId },
    select: commentSelect,
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
}

export async function createTicketComment(user, ticketId, content) {
  const ticket = await requireVisibleTicket(user, ticketId);

  if (ticket.status === "FERME") {
    throw new HttpError(409, "Ticket fermé");
  }

  return prisma.comment.create({
    data: {
      content,
      authorId: user.id,
      ticketId,
    },
    select: commentSelect,
  });
}
