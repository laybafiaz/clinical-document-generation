// E-mails are case-insensitive: every lookup, comparison and stored key uses this form.
export function normalizeEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}
