import { z } from "zod";
import { idParamSchema, idSchema } from "./common.schema.js";

const ticketStatus = z.enum(["OUVERT", "EN_COURS", "RESOLU", "FERME"]);

export const createTicketSchema = z.object({
  title: z.string().trim().min(3).max(150),
  description: z.string().trim().min(10).max(5000),
  priority: z.enum(["BASSE", "NORMALE", "HAUTE"]).optional(),
});

export const assignmentSchema = z.strictObject({
  technicianId: idSchema.nullable(),
});

export const ticketListQuerySchema = z.strictObject({
  status: ticketStatus.optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export const statusSchema = z.strictObject({ status: ticketStatus });
export const updateTicketSchema = z.union([statusSchema, assignmentSchema]);

export const commentSchema = z.strictObject({
  content: z.string().trim().min(1).max(2000),
});

export const historyQuerySchema = z.strictObject({
  limit: z.string().regex(/^[1-9]\d*$/).transform(Number)
    .pipe(z.number().int().min(1).max(100)).optional(),
  cursor: idParamSchema.optional(),
});

export const dashboardQuerySchema = z.strictObject({
  status: ticketStatus.or(z.literal("")).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.string().regex(/^[1-9]\d*$/).max(10).optional(),
});

export const ticketDetailQuerySchema = dashboardQuerySchema.extend({
  cursor: idParamSchema.optional(),
});

export const joinTicketSchema = z.strictObject({ ticketId: idSchema });
