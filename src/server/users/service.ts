import type { Principal } from "../auth/principal";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { notifyRoleSet } from "../notifications/notify";
import { normalizeEmail } from "../../shared/email";
import type { CreateUserRequest, UpdateUserRequest } from "../../shared/api/users";
import { newUser, toSummary, withRole, withStatus } from "./accounts";
import type { User } from "./store";

// Active and pending accounts matching the query: who can be assigned as a tester.
export async function searchUsers(deps: Deps, q: string): Promise<ReturnType<typeof toSummary>[]> {
  const needle = q.trim().toLowerCase();
  return (await deps.users.list())
    .filter((user) => user.status !== "inactive")
    .filter((user) => !needle || `${user.name} ${user.email} ${user.role}`.toLowerCase().includes(needle))
    .map(toSummary);
}

export async function createUser(deps: Deps, principal: Principal, input: CreateUserRequest): Promise<User> {
  const user = newUser(input);
  if (await deps.users.get(user.email)) throw new HttpError(409, "user_exists", "An account with that email already exists.");
  await deps.users.append(user, principal.user.email);
  return user;
}

export async function updateUser(deps: Deps, principal: Principal, email: string, patch: UpdateUserRequest): Promise<User> {
  const key = normalizeEmail(email);
  const self = key === principal.user.email;
  if (patch.persona !== undefined) {
    if (self) throw new HttpError(409, "self_role_change", "You cannot change your own role.");
    const target = await deps.users.get(key);
    if (!target) throw new HttpError(404, "user_not_found", "User not found.");
    const { user, first, changed } = withRole(target, patch.persona);
    if (!first && !changed) return user;
    await deps.users.append(user, principal.user.email);
    await notifyRoleSet(deps, user, principal.user.name, first);
    return user;
  }
  const status = patch.status as "active" | "inactive";
  if (self && status === "inactive") throw new HttpError(409, "self_deactivate", "You cannot deactivate your own account.");
  const target = await deps.users.get(key);
  if (!target) throw new HttpError(404, "user_not_found", "User not found.");
  if (status === "active" && !target.persona) throw new HttpError(409, "role_required", "Assign a role before activating this user.");
  const user = withStatus(target, status);
  await deps.users.append(user, principal.user.email);
  return user;
}
