import { handle, json } from "@/server/http";
import { toSummary } from "@/server/users/accounts";
import { createUser, searchUsers } from "@/server/users/service";
import { CreateUserRequest } from "@/shared/api/users";

// Who can be assigned as a tester (skills creators) and the roster (administrators).
export const GET = handle({ auth: "required", permission: ["skill.create", "user.manage"] }, async ({ url, deps }) =>
  json(await searchUsers(deps, url.searchParams.get("q") ?? "")),
);

export const POST = handle({ auth: "required", permission: "user.manage", body: CreateUserRequest }, async ({ principal, body, deps }) =>
  json(toSummary(await createUser(deps, principal, body)), { status: 201 }),
);
