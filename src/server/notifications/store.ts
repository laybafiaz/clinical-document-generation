import { randomBytes } from "node:crypto";
import type { Database, Row, Types } from "../data/bigquery";
import { toDate, toText } from "../data/values";
import { normalizeEmail } from "../../shared/email";

export interface Notification {
  id: string;
  recipientEmail: string;
  // The subject: a skill id, or `user:<email>` for account notices.
  skillId: string;
  skillName: string;
  title: string;
  body: string;
  createdAt: Date;
  readAt: Date | null;
}

const TABLE = "notifications_versions";
const TYPES: Types = {
  id: "STRING", recipient_email: "STRING", skill_id: "STRING", skill_name: "STRING", title: "STRING",
  body: "STRING", created_at: "TIMESTAMP", read_at: "TIMESTAMP", written_at: "TIMESTAMP",
};
const COLUMNS = Object.keys(TYPES);

export function newNotificationId(): string {
  return `ntf-${randomBytes(8).toString("hex")}`;
}

// Append-only; the current notice is the newest row per id. recipient_email
// never changes across a notice's versions, so it is a valid pre-window scope.
export class NotificationsStore {
  constructor(
    private readonly db: Database,
    readonly now: () => Date = () => new Date(),
  ) {}

  private row(notification: Notification, writtenAt: Date): Row {
    return {
      id: notification.id,
      recipient_email: normalizeEmail(notification.recipientEmail),
      skill_id: notification.skillId,
      skill_name: notification.skillName,
      title: notification.title,
      body: notification.body,
      created_at: notification.createdAt,
      read_at: notification.readAt,
      written_at: writtenAt,
    };
  }

  async append(notification: Notification): Promise<void> {
    await this.db.insert(TABLE, this.row(notification, this.now()), TYPES);
  }

  // One statement for many notices (mark-all-read), all with the same written_at.
  async appendMany(notifications: Notification[]): Promise<void> {
    if (!notifications.length) return;
    const at = this.now();
    await this.db.insertMany(TABLE, notifications.map((n) => this.row(n, at)), TYPES);
  }

  async listFor(email: string): Promise<Notification[]> {
    const rows = await this.db.current(TABLE, {
      key: "id",
      columns: COLUMNS,
      scope: { recipient_email: { value: normalizeEmail(email), type: "STRING" } },
      sort: [{ column: "created_at", direction: "DESC" }],
    });
    return rows.map(fromRow);
  }

  async unreadFor(email: string, subjectId: string, title: string): Promise<Notification | undefined> {
    return (await this.listFor(email)).find((n) => n.skillId === subjectId && n.title === title && n.readAt === null);
  }
}

function fromRow(row: Row): Notification {
  return {
    id: toText(row.id),
    recipientEmail: normalizeEmail(toText(row.recipient_email)),
    skillId: toText(row.skill_id),
    skillName: toText(row.skill_name),
    title: toText(row.title),
    body: toText(row.body),
    createdAt: toDate(row.created_at) ?? new Date(0),
    readAt: toDate(row.read_at),
  };
}
