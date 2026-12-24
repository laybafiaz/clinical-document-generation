import { z } from "zod";

export const NotificationOut = z.object({
  id: z.string(),
  skill_id: z.string(),
  skill_name: z.string(),
  title: z.string(),
  body: z.string(),
  // success | warning | danger | info — the colour the UI gives this notice.
  tone: z.string(),
  // In-app path: the skill for skill notices, home for account notices.
  href: z.string(),
  created_at: z.string(),
  read: z.boolean(),
  // The step this notice asked for has been taken; the UI greys it out and shows `stage`.
  done: z.boolean(),
  stage: z.string(),
});
export type NotificationOut = z.output<typeof NotificationOut>;

export const NotificationList = z.object({ unread_count: z.number().int(), items: z.array(NotificationOut) });
export type NotificationList = z.output<typeof NotificationList>;
