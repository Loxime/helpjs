import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";
import { getVisibleTicketById } from "./tickets.service.js";

const commentSelect = {
  id: true,
  content: true,
  authorId: true,
  ticketId: true,
  createdAt: true,
  author: {
    select: {
      email: true,
      anonymizedAt: true,
    },
  },
};

function toPublicComment({ author, ...comment }) {
  return {
    ...comment,
    authorEmail: author.anonymizedAt === null
      ? author.email
      : null,
  };
}

async function requireVisibleTicket(user, ticketId, db = prisma) {
  const ticket = await getVisibleTicketById(user, ticketId, db);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  return ticket;
}

export async function listTicketComments(user, ticketId) {
  await requireVisibleTicket(user, ticketId);

  const comments = await prisma.comment.findMany({
    where: { ticketId },
    select: commentSelect,
    orderBy: [
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });

  return comments.map(toPublicComment);
}

export async function createTicketComment(user, ticketId, content) {
  return prisma.$transaction(async (tx) => {
    const ticket = await requireVisibleTicket(user, ticketId, tx);

    if (ticket.status === "FERME") {
      throw new HttpError(409, "Ticket fermé");
    }

    const comment = await tx.comment.create({
      data: {
        content,
        authorId: user.id,
        ticketId,
      },
      select: commentSelect,
    });

    return toPublicComment(comment);
  });
}
