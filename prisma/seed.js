import "dotenv/config";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import bcrypt from "bcrypt";

const accounts = [
  {
    key: "USER",
    email: "demo.user@helpjs.invalid",
    password: "HelpjsUser!2026",
    role: "USER",
  },
  {
    key: "TECH",
    email: "demo.tech@helpjs.invalid",
    password: "HelpjsTech!2026",
    role: "TECH",
  },
  {
    key: "ADMIN",
    email: "demo.admin@helpjs.invalid",
    password: "HelpjsAdmin!2026",
    role: "ADMIN",
  },
];

const tickets = [
  {
    key: "wifi",
    title: "[DEMO] Wi-Fi instable",
    description: "La connexion Wi-Fi se coupe régulièrement.",
    priority: "HAUTE",
    status: "OUVERT",
    technician: null,
    comments: [
      ["USER", "Les coupures ont commencé ce matin."],
    ],
  },
  {
    key: "printer",
    title: "[DEMO] Imprimante indisponible",
    description: "L'imprimante ne répond plus aux demandes.",
    priority: "NORMALE",
    status: "EN_COURS",
    technician: "TECH",
    comments: [
      ["USER", "Impossible d'imprimer depuis la salle."],
      ["TECH", "Je vérifie la connexion réseau."],
    ],
  },
  {
    key: "microsoft",
    title: "[DEMO] Connexion Microsoft",
    description: "L'accès au compte Microsoft a été rétabli.",
    priority: "HAUTE",
    status: "RESOLU",
    technician: "TECH",
    comments: [
      ["USER", "Je ne pouvais plus accéder à mon compte."],
      ["TECH", "Le compte est de nouveau accessible."],
    ],
  },
  {
    key: "keyboard",
    title: "[DEMO] Clavier remplacé",
    description: "Le clavier défectueux a été remplacé.",
    priority: "BASSE",
    status: "FERME",
    technician: "TECH",
    comments: [
      ["USER", "Le remplacement fonctionne parfaitement."],
    ],
  },
];

export function validateDemoSeedEnvironment(env) {
  if (env.NODE_ENV === "production") {
    throw new Error("Seed interdit en production");
  }

  if (env.DEMO_SEED_CONFIRM !== "YES") {
    throw new Error("Confirmation explicite requise");
  }

  const url = env.DATABASE_URL;

  if (
    typeof url !== "string"
    || !url.startsWith("file:/")
    || !url.endsWith("/helpjs.demo.db")
  ) {
    throw new Error("Base de démonstration invalide");
  }
}

export async function seedDemo(prisma) {
  const allowedEmails = accounts.map(account => account.email);

  return prisma.$transaction(async (tx) => {
    const foreignUser = await tx.user.findFirst({
      where: {
        email: { notIn: allowedEmails },
      },
      select: { id: true },
    });

    if (foreignUser) {
      throw new Error(
        "La base contient des comptes non liés à la démonstration"
      );
    }

    const users = {};

    for (const account of accounts) {
      let user = await tx.user.findUnique({
        where: { email: account.email },
      });

      if (user) {
        if (
          user.role !== account.role
          || user.disabledAt !== null
          || user.anonymizedAt !== null
        ) {
          throw new Error(
            "Un compte de démonstration a été modifié"
          );
        }
      } else {
        user = await tx.user.create({
          data: {
            email: account.email,
            passwordHash: await bcrypt.hash(account.password, 12),
            role: account.role,
          },
        });
      }

      users[account.key] = user;
    }

    for (const definition of tickets) {
      const authorId = users.USER.id;

      let ticket = await tx.ticket.findFirst({
        where: {
          title: definition.title,
          authorId,
        },
      });

      if (!ticket) {
        ticket = await tx.ticket.create({
          data: {
            title: definition.title,
            description: definition.description,
            priority: definition.priority,
            status: definition.status,
            authorId,
            technicianId: definition.technician
              ? users[definition.technician].id
              : null,
          },
        });
      }

      for (const [role, content] of definition.comments) {
        const author = users[role];

        const existing = await tx.comment.findFirst({
          where: {
            ticketId: ticket.id,
            authorId: author.id,
            content,
          },
          select: { id: true },
        });

        if (!existing) {
          await tx.comment.create({
            data: {
              ticketId: ticket.id,
              authorId: author.id,
              content,
            },
          });
        }
      }
    }

    return {
      users: accounts.length,
      tickets: tickets.length,
      comments: tickets.reduce(
        (total, ticket) => total + ticket.comments.length,
        0
      ),
    };
  });
}

async function main() {
  validateDemoSeedEnvironment(process.env);

  const { prisma } = await import("../src/db.js");

  try {
    const result = await seedDemo(prisma);

    console.log(
      `Démonstration initialisée : `
      + `${result.users} comptes, `
      + `${result.tickets} tickets, `
      + `${result.comments} commentaires`
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (
  process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
