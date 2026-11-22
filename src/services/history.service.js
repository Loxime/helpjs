import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";
import { getVisibleTicketById } from "./tickets.service.js";

const eventSelect = {
  id: true,
  type: true,
  actorId: true,
  ticketId: true,
  fromStatus: true,
  toStatus: true,
  fromTechnicianId: true,
  toTechnicianId: true,
  createdAt: true,
};

export async function listTicketHistory(user, ticketId, limit, cursor) {
  const ticket = await getVisibleTicketById(user, ticketId);

  if (!ticket) {
    throw new HttpError(404, "Ticket introuvable");
  }

  const events = await prisma.ticketEvent.findMany({
    where: {
      ticketId,
      ...(cursor === null ? {} : { id: { gt: cursor } }),
    },
    select: eventSelect,
    orderBy: { id: "asc" },
    take: limit + 1,
  });

  const items = events.slice(0, limit);

  return {
    items,
    nextCursor: events.length > limit
      ? items[items.length - 1].id
      : null,
  };
}
