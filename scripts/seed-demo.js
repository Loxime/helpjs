import bcrypt from "bcrypt";

import { prisma } from "../src/db.js";

const expectedDatabase = "file:/app/prisma/helpjs.db";
const password = process.env.DEMO_PASSWORD;

if (
  process.env.NODE_ENV === "production" ||
  process.env.DEMO_SEED !== "1" ||
  process.env.DATABASE_URL !== expectedDatabase
) {
  throw new Error("Seed autorisée uniquement sur la base locale de développement");
}

if (
  !password ||
  password.length < 12 ||
  Buffer.byteLength(password, "utf8") > 72
) {
  throw new Error("DEMO_PASSWORD doit contenir entre 12 caractères et 72 octets");
}

const accounts = [
  { key: "user", email: "demo-user@helpjs.test", role: "USER" },
  { key: "other", email: "demo-other@helpjs.test", role: "USER" },
  { key: "tech", email: "demo-tech@helpjs.test", role: "TECH" },
  { key: "admin", email: "demo-admin@helpjs.test", role: "ADMIN" },
];

const tickets = [
  {
    title: "[DEMO] Ordinateur bloqué au démarrage",
    description: "Le poste affiche un écran noir après le démarrage.",
    priority: "HAUTE",
    status: "EN_COURS",
    author: "user",
    technician: "tech",
  },
  {
    title: "[DEMO] Demande d'accès VPN",
    description: "Accès VPN nécessaire pour travailler à distance.",
    priority: "NORMALE",
    status: "OUVERT",
    author: "user",
  },
  {
    title: "[DEMO] Imprimante indisponible",
    description: "L'imprimante du bureau ne répond plus aux demandes.",
    priority: "BASSE",
    status: "RESOLU",
    author: "user",
    technician: "tech",
  },
  {
    title: "[DEMO] Problème de messagerie",
    description: "Une erreur empêchait l'envoi et la réception des messages.",
    priority: "HAUTE",
    status: "FERME",
    author: "user",
    technician: "tech",
  },
  {
    title: "[DEMO] Installation d'un logiciel",
    description: "Installation d'un outil métier sur un nouveau poste.",
    priority: "NORMALE",
    status: "OUVERT",
    author: "other",
    technician: "tech",
  },
  {
    title: "[DEMO] Accès au dossier partagé",
    description: "Le dossier partagé du service est inaccessible.",
    priority: "HAUTE",
    status: "OUVERT",
    author: "other",
  },
];

const transitions = {
  OUVERT: [],
  EN_COURS: [["OUVERT", "EN_COURS"]],
  RESOLU: [
    ["OUVERT", "EN_COURS"],
    ["EN_COURS", "RESOLU"],
  ],
  FERME: [
    ["OUVERT", "EN_COURS"],
    ["EN_COURS", "RESOLU"],
    ["RESOLU", "FERME"],
  ],
};

async function main() {
  const passwordHash = await bcrypt.hash(password, 12);
  const counts = { users: 0, tickets: 0, comments: 0, events: 0 };

  await prisma.$transaction(async (tx) => {
    const users = {};

    for (const account of accounts) {
      let user = await tx.user.findUnique({
        where: { email: account.email },
      });

      if (user && user.role !== account.role) {
        throw new Error(`Rôle inattendu pour ${account.email}`);
      }

      if (!user) {
        user = await tx.user.create({
          data: {
            email: account.email,
            passwordHash,
            role: account.role,
          },
        });
        counts.users++;
      }

      users[account.key] = user;
    }

    for (const item of tickets) {
      const author = users[item.author];
      const technician = item.technician
        ? users[item.technician]
        : null;

      const existing = await tx.ticket.findFirst({
        where: {
          title: item.title,
          authorId: author.id,
        },
      });

      // Une seed répétée ne modifie pas les tickets existants.
      if (existing) continue;

      const ticket = await tx.ticket.create({
        data: {
          title: item.title,
          description: item.description,
          priority: item.priority,
          status: item.status,
          authorId: author.id,
          technicianId: technician?.id ?? null,
        },
      });
      counts.tickets++;

      if (technician) {
        await tx.ticketEvent.create({
          data: {
            type: "ASSIGNMENT_CHANGED",
            ticketId: ticket.id,
            actorId: users.admin.id,
            fromTechnicianId: null,
            toTechnicianId: technician.id,
          },
        });
        counts.events++;
      }

      for (const [fromStatus, toStatus] of transitions[item.status]) {
        await tx.ticketEvent.create({
          data: {
            type: "STATUS_CHANGED",
            ticketId: ticket.id,
            actorId: toStatus === "FERME" ? users.admin.id : technician.id,
            fromStatus,
            toStatus,
          },
        });
        counts.events++;
      }

      const messages = [
        {
          authorId: author.id,
          content: "Bonjour, pouvez-vous examiner ce problème ?",
        },
      ];

      if (technician) {
        messages.push({
          authorId: technician.id,
          content: "La demande a été prise en compte.",
        });
      }

      for (const message of messages) {
        await tx.comment.create({
          data: {
            ticketId: ticket.id,
            ...message,
          },
        });
        counts.comments++;
      }
    }
  }, { timeout: 30000 });

  console.log("Seed terminée :", counts);
  console.log("Comptes :", accounts.map(({ email, role }) => `${role}: ${email}`));
  console.log("Les comptes préexistants n'ont pas été modifiés.");
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
