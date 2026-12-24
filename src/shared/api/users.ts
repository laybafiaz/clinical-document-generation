import { z } from "zod";

// The administration row the browser renders (unchanged from the previous API).
export const UserSummary = z.object({
  email: z.string(),
  name: z.string(),
  role: z.string(),
  skill_count: z.number(),
  doc_count: z.number(),
  is_online: z.boolean(),
  status: z.enum(["active", "inactive", "pending"]),
  persona: z.string(),
});
export type UserSummary = z.infer<typeof UserSummary>;

export const CreateUserRequest = z.object({
  email: z.string().trim().min(3).max(320),
  name: z.string().trim().min(1).max(200),
  persona: z.string().trim().min(1).max(64),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequest>;

// Exactly one of the two: assign/change the role, or activate/deactivate.
export const UpdateUserRequest = z
  .object({
    persona: z.string().trim().min(1).max(64).optional(),
    status: z.enum(["active", "inactive"]).optional(),
  })
  .refine((value) => (value.persona === undefined) !== (value.status === undefined), {
    message: "Send exactly one of persona or status.",
  })
  .describe("Send exactly one of persona or status.");
export type UpdateUserRequest = z.infer<typeof UpdateUserRequest>;
