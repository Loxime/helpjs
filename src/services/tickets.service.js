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
      return {};

    case "ADMIN":
      return {};

    default:
      throw new HttpError(403, "Accès interdit");
  }
}

const priorityRank = {
  HAUTE: 0,
  NORMALE: 1,
  BASSE: 2,
};

export function buildVisibleTicketsWhere(
  user,
  status = undefined,
  q = undefined
) {
  return {
    ...visibleTicketsFilter(user),
    ...(status === undefined ? {} : { status }),
    ...(q === undefined ? {} : {
      OR: [
        { title: { contains: q } },
        { description: { contains: q } },
      ],
    }),
  };
}

export async function listVisibleTickets(
  user,
  status = undefined,
  q = undefined
) {
  const tickets = await prisma.ticket.findMany({
    where: buildVisibleTicketsWhere(user, status, q),
    select: {
      ...ticketSelect,
      _count: {
        select: { comments: true },
      },
    },
    orderBy: [
      { createdAt: "desc" },
      { id: "desc" },
    ],
  });

  const ticketsWithCounts = tickets.map(({ _count, ...ticket }) => ({
    ...ticket,
    commentCount: _count.comments,
  }));

  if (user.role === "USER") {
    return ticketsWithCounts;
  }

  return ticketsWithCounts.sort((left, right) => {
    const assignmentDifference =
      Number(right.technicianId === null) -
      Number(left.technicianId === null);

    if (assignmentDifference !== 0) {
      return assignmentDifference;
    }

    const priorityDifference =
      priorityRank[left.priority] - priorityRank[right.priority];

    if (priorityDifference !== 0) {
      return priorityDifference;
    }

    const dateDifference =
      right.createdAt.getTime() - left.createdAt.getTime();

    return dateDifference || right.id - left.id;
  });
}

const ticketPageSelect = {
  ...ticketSelect,
  _count: {
    select: { comments: true },
  },
};

const ticketPageOrder = [
  { createdAt: "desc" },
  { id: "desc" },
];

const technicianPageBuckets = [
  { technicianId: null, priority: "HAUTE" },
  { technicianId: null, priority: "NORMALE" },
  { technicianId: null, priority: "BASSE" },
  { technicianId: { not: null }, priority: "HAUTE" },
  { technicianId: { not: null }, priority: "NORMALE" },
  { technicianId: { not: null }, priority: "BASSE" },
];

function validateTicketPage(page, pageSize) {
  if (
    !Number.isSafeInteger(page)
    || page < 1
    || !Number.isSafeInteger(pageSize)
    || pageSize < 1
    || pageSize > 100
    || !Number.isSafeInteger((page - 1) * pageSize)
  ) {
    throw new HttpError(400, "Pagination invalide");
  }
}

export async function listVisibleTicketsPage(
  user,
  { status, q, page = 1, pageSize = 20 } = {},
  db = prisma
) {
  validateTicketPage(page, pageSize);

  const where = buildVisibleTicketsWhere(user, status, q);
  const offset = (page - 1) * pageSize;

  let total;
  let tickets = [];

  if (user.role === "USER") {
    total = await db.ticket.count({ where });

    if (offset < total) {
      tickets = await db.ticket.findMany({
        where,
        select: ticketPageSelect,
        orderBy: ticketPageOrder,
        skip: offset,
        take: pageSize,
      });
    }
  } else {
    const counts = await Promise.all(
      technicianPageBuckets.map((bucket) =>
        db.ticket.count({
          where: { ...where, ...bucket },
        })
      )
    );

    total = counts.reduce((sum, count) => sum + count, 0);

    if (offset < total) {
      let preceding = 0;

      for (let index = 0; index < technicianPageBuckets.length; index++) {
        const count = counts[index];
        const skip = Math.max(0, offset - preceding);

        preceding += count;

        if (skip >= count || tickets.length >= pageSize) {
          continue;
        }

        const chunk = await db.ticket.findMany({
          where: {
            ...where,
            ...technicianPageBuckets[index],
          },
          select: ticketPageSelect,
          orderBy: ticketPageOrder,
          skip,
          take: Math.min(pageSize - tickets.length, count - skip),
        });

        tickets.push(...chunk);
      }
    }
  }

  return {
    tickets: tickets.map(({ _count, ...ticket }) => ({
      ...ticket,
      commentCount: _count.comments,
    })),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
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

export async function getVisibleTicketById(user, id, db = prisma) {
  return db.ticket.findFirst({
    where: {
      id,
      ...visibleTicketsFilter(user),
    },
    select: ticketSelect,
  });
}

export async function assignTicket(user, ticketId, technicianId) {
  if (user.role !== "ADMIN" && user.role !== "TECH") {
    throw new HttpError(403, "Accès interdit");
  }

  if (user.role === "TECH" && technicianId !== user.id) {
    throw new HttpError(403, "Accès interdit");
  }

  try {
    return await prisma.$transaction(async (tx) => {
      if (technicianId !== null) {
        const technician = await tx.user.findFirst({
          where: {
            id: technicianId,
            role: { in: ["TECH", "ADMIN"] },
            disabledAt: null,
            anonymizedAt: null,
          },
          select: { id: true },
        });

        if (!technician) {
          throw new HttpError(400, "Technicien invalide");
        }
      }

      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId },
        select: ticketSelect,
      });

      if (!ticket) {
        throw new HttpError(404, "Ticket introuvable");
      }

      const claimsFreeTicket = technicianId === user.id
        && ticket.status === "OUVERT"
        && ticket.technicianId === null;

      if (user.role === "TECH" || claimsFreeTicket) {
        if (ticket.status !== "OUVERT" || ticket.technicianId !== null) {
          throw new HttpError(409, "Ticket indisponible");
        }

        const claimed = await tx.ticket.updateMany({
          where: {
            id: ticketId,
            status: "OUVERT",
            technicianId: null,
          },
          data: {
            technicianId: user.id,
            status: "EN_COURS",
          },
        });

        if (claimed.count !== 1) {
          throw new HttpError(409, "Ticket modifié entre-temps");
        }

        await tx.ticketEvent.create({
          data: {
            type: "ASSIGNMENT_CHANGED",
            ticketId,
            actorId: user.id,
            fromTechnicianId: null,
            toTechnicianId: user.id,
          },
        });

        await tx.ticketEvent.create({
          data: {
            type: "STATUS_CHANGED",
            ticketId,
            actorId: user.id,
            fromStatus: "OUVERT",
            toStatus: "EN_COURS",
          },
        });

        return tx.ticket.findUnique({
          where: { id: ticketId },
          select: ticketSelect,
        });
      }

      if (ticket.technicianId === technicianId) {
        return ticket;
      }

      const updated = await tx.ticket.update({
        where: { id: ticketId },
        data: { technicianId },
        select: ticketSelect,
      });

      await tx.ticketEvent.create({
        data: {
          type: "ASSIGNMENT_CHANGED",
          ticketId,
          actorId: user.id,
          fromTechnicianId: ticket.technicianId,
          toTechnicianId: technicianId,
        },
      });

      return updated;
    });
  } catch (error) {
    if (error.code === "P2025") {
      throw new HttpError(404, "Ticket introuvable");
    }

    throw error;
  }
}

const statusTransitions = {
  OUVERT: {
    EN_COURS: ["TECH", "ADMIN"],
    RESOLU: ["TECH", "ADMIN"],
  },
  EN_COURS: {
    OUVERT: ["TECH", "ADMIN"],
    RESOLU: ["TECH", "ADMIN"],
  },
  RESOLU: {
    OUVERT: ["USER", "TECH", "ADMIN"],
    EN_COURS: ["TECH", "ADMIN"],
    FERME: ["ADMIN"],
  },
  FERME: {},
};

function canModifyStatus(user, ticket) {
  return user.role !== "TECH" || ticket.technicianId === user.id;
}

function canChangeStatus(user, ticket, nextStatus, allowedRoles) {
  if (ticket.status === "RESOLU" && nextStatus === "OUVERT") {
    return ticket.authorId === user.id;
  }

  return canModifyStatus(user, ticket) &&
    allowedRoles.includes(user.role);
}

export function getAllowedNextStatuses(user, ticket) {
  return Object.entries(statusTransitions[ticket.status] ?? {})
    .filter(([nextStatus, allowedRoles]) =>
      canChangeStatus(user, ticket, nextStatus, allowedRoles) &&
      (!["EN_COURS", "RESOLU"].includes(nextStatus)
        || ticket.technicianId !== null)
    )
    .map(([nextStatus]) => nextStatus);
}

export async function changeTicketStatus(user, ticketId, nextStatus) {
  return prisma.$transaction(async (tx) => {
    const ticket = await getVisibleTicketById(user, ticketId, tx);

    if (!ticket) {
      throw new HttpError(404, "Ticket introuvable");
    }

    const allowedRoles = statusTransitions[ticket.status]?.[nextStatus];

    if (!allowedRoles) {
      throw new HttpError(409, "Transition de statut invalide");
    }

    if (!canChangeStatus(user, ticket, nextStatus, allowedRoles)) {
      throw new HttpError(403, "Accès interdit");
    }

    if (
      ["EN_COURS", "RESOLU"].includes(nextStatus)
      && ticket.technicianId === null
    ) {
      throw new HttpError(409, "Aucun technicien assigné");
    }

    const result = await tx.ticket.updateMany({
      where: {
        id: ticketId,
        status: ticket.status,
        technicianId: ticket.technicianId,
      },
      data: { status: nextStatus },
    });

    if (result.count !== 1) {
      throw new HttpError(409, "Ticket modifié entre-temps");
    }

    await tx.ticketEvent.create({
      data: {
        type: "STATUS_CHANGED",
        ticketId,
        actorId: user.id,
        fromStatus: ticket.status,
        toStatus: nextStatus,
      },
    });

    return tx.ticket.findUnique({
      where: { id: ticketId },
      select: ticketSelect,
    });
  });
}
