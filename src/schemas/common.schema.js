import { z } from "zod";

export const idSchema = z.number().int().positive().max(2147483647);
export const idParamSchema = z.string().regex(/^[1-9]\d*$/)
  .transform(Number).pipe(idSchema);
export const idParamsSchema = z.strictObject({ id: idParamSchema });
export const roleSchema = z.enum(["USER", "TECH", "ADMIN"]);
