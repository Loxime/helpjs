import { z } from "zod";

const emailSchema = z.string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254));

const validPasswordSize = (value) =>
  Buffer.byteLength(value, "utf8") <= 72;

export const registerSchema = z.object({
  email: emailSchema,
  password: z.string()
    .min(12)
    .refine(validPasswordSize),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string()
    .min(1)
    .refine(validPasswordSize),
});
