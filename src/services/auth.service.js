import bcrypt from "bcrypt";
import { prisma } from "../db.js";
import { HttpError } from "../HttpError.js";
import jwt from "jsonwebtoken";

export function signToken(user) {
  const { id, email, role } = user;

  return jwt.sign({ id, email, role }, process.env.JWT_SECRET, {
    expiresIn: "2h",
  });
}

export function verifyToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: ["HS256"],
  });
}

function normalizeEmail(email) {
  return typeof email === "string"
    ? email.trim().toLowerCase()
    : "";
}

export async function register({ email, password }) {
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedEmail || typeof password !== "string" || password.length < 12) {
    throw new HttpError(400, "Données d'inscription invalides");
  }

  const passwordHash = await bcrypt.hash(password, 12);

  try {
    return await prisma.user.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        role: "USER",
      },
      select: {
        id: true,
        email: true,
        role: true,
      },
    });
  } catch (error) {
    if (error.code === "P2002") {
      throw new HttpError(409, "Email déjà utilisé");
    }

    throw error;
  }
}

export async function login({ email, password }) {
  const normalizedEmail = normalizeEmail(email);
  const invalidCredentials = () =>
    new HttpError(401, "Email ou mot de passe incorrect");

  if (!normalizedEmail || typeof password !== "string") {
    throw invalidCredentials();
  }

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: {
      id: true,
      email: true,
      role: true,
      passwordHash: true,
      disabledAt: true,
      anonymizedAt: true,
    },
  });

  if (!user || user.disabledAt || user.anonymizedAt) {
    throw invalidCredentials();
  }

  const validPassword = await bcrypt.compare(
    password,
    user.passwordHash
  );

  if (!validPassword) {
    throw invalidCredentials();
  }

  return {
    id: user.id,
    email: user.email,
    role: user.role,
  };
}
