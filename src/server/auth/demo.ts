import type { Config } from "../config";
import { normalizeEmail } from "../../shared/email";
import type { Persona } from "./rbac";

export interface DemoAccount {
  email: string;
  name: string;
  persona: Persona;
  role: string;
  initials: string;
  status: "active" | "inactive";
}

// The demo roster (one account per persona plus one inactive account). The
// roster is written to users_versions on first use and never overwrites a
// role an administrator assigned since.
export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  { email: "sarah.chen@example.com", name: "Sarah Chen", persona: "document-creator", role: "Document Author", initials: "SC", status: "active" },
  { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active" },
  { email: "jordan.lee@example.com", name: "Jordan Lee", persona: "business-admin", role: "Business Administrator", initials: "JL", status: "active" },
  { email: "alex.rivera@example.com", name: "Alex Rivera", persona: "administrator", role: "System Administrator", initials: "AR", status: "active" },
  { email: "sam.nguyen@example.com", name: "Sam Nguyen", persona: "document-creator", role: "Document Author", initials: "SN", status: "inactive" },
];

export const DEMO_EMAILS: ReadonlySet<string> = new Set(DEMO_ACCOUNTS.map((account) => account.email));

export function isDemoAccount(email: string | null | undefined): boolean {
  return DEMO_EMAILS.has(normalizeEmail(email));
}

// Dev mode always has the e-mail + password form. In iap mode it exists only
// when DOCFORGE_IAP_DEMO_LOGIN=1, and then only for the roster above.
export function passwordLoginEnabled(config: Config): boolean {
  return config.authMode === "dev" || config.iapDemoLogin;
}
