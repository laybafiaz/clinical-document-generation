import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { DOCUMENT_SUBJECT, USER_SUBJECT } from "./notify";
import type { User } from "../users/store";
import type { NotificationList, NotificationOut } from "../../shared/api/notifications";
import { toOut, type Lookups } from "./present";

// One read of the skills and the roster serves every notice in the list.
async function lookups(deps: Deps): Promise<Lookups> {
  const [skills, users] = await Promise.all([deps.skills.list(), deps.users.list()]);
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const byEmail = new Map(users.map((user) => [user.email, user]));
  return { skill: (id) => byId.get(id), user: (email) => byEmail.get(email.trim().toLowerCase()) };
}

// A notice whose skill no longer exists is not listed. A notice that names
// no skill (empty id), a user:-scoped one (role requests/assignments) or a
// document:-scoped one (an invitation to author) is not about a skill, so it
// always survives.
export async function listNotifications(deps: Deps, user: User): Promise<NotificationList> {
  const look = await lookups(deps);
  const notSkill = (id: string) => !id || id.startsWith(USER_SUBJECT) || id.startsWith(DOCUMENT_SUBJECT);
  const live = (await deps.notifications.listFor(user.email)).filter((record) => notSkill(record.skillId) || look.skill(record.skillId));
  const items = live.map((record) => toOut(record, look));
  return { unread_count: items.filter((item) => !item.read && !item.done).length, items };
}

export async function markRead(deps: Deps, user: User, notificationId: string): Promise<NotificationOut> {
  const record = (await deps.notifications.listFor(user.email)).find((item) => item.id === notificationId);
  if (!record) throw new HttpError(404, "notification_not_found", "Notification not found.");
  const read = record.readAt === null ? { ...record, readAt: deps.now() } : record;
  if (record.readAt === null) await deps.notifications.append(read);
  return toOut(read, await lookups(deps));
}

// One write for every unread notice, not one per notice.
export async function markAllRead(deps: Deps, user: User): Promise<NotificationList> {
  const now = deps.now();
  const unread = (await deps.notifications.listFor(user.email)).filter((item) => item.readAt === null);
  await deps.notifications.appendMany(unread.map((item) => ({ ...item, readAt: now })));
  return listNotifications(deps, user);
}
