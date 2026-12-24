import { HttpError } from "@/server/errors";
import { handle, json } from "@/server/http";
import { toSummary } from "@/server/users/accounts";
import { updateUser } from "@/server/users/service";
import { UpdateUserRequest } from "@/shared/api/users";

// Assign or change a role (a pending user becomes active with it), or
// activate/deactivate an account. The e-mail is the stable identifier.
export const PATCH = handle({ auth: "required", permission: "user.manage", body: UpdateUserRequest }, async ({ principal, params, body, deps }) =>
  json(toSummary(await updateUser(deps, principal, emailParam(params.email), body))),
);

// The router hands the segment over decoded; a value that cannot be decoded
// a second time (a stray percent sign) names no account.
function emailParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(404, "user_not_found", "User not found.");
  }
}
