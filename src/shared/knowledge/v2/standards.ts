import { z } from "zod";
export const StandardApproval = z.discriminatedUnion("state", [
  z.object({ state: z.literal("draft"), version: z.string().min(1) }),
  z.object({ state: z.literal("in_review"), version: z.string().min(1) }),
  z.object({
    state: z.literal("approved"),
    version: z.string().min(1),
    approver: z.string().min(1),
    date: z.iso.date(),
  }),
  z.object({ state: z.literal("retired"), version: z.string().min(1) }),
]);
