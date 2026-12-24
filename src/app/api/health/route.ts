import { handle, json } from "@/server/http";

export const GET = handle({ auth: "none" }, async () => json({ status: "ok" }));
