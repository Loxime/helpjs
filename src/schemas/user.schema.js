import { z } from "zod";
import { roleSchema } from "./common.schema.js";
import { registerSchema } from "./auth.schema.js";

export const roleUpdateSchema = z.strictObject({ role: roleSchema });

export const adminUserCreateSchema = registerSchema
  .extend({ role: roleSchema })
  .strict();
