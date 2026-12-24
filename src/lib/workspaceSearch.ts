import { loginHref } from "./rbac";

/**
 * Where "Enter" with no matching hit sends the searcher. A signed-in person
 * is never sent to a login screen for an area they lack: Skill Studio when
 * it's open to them, otherwise home. A signed-out caller is sent to sign in
 * for the area their query names.
 */
export function fallbackHref(
  query: string,
  opts: { signedIn: boolean; canSkills: boolean; canDocs: boolean }
): string {
  const { signedIn, canSkills, canDocs } = opts;
  if (signedIn) {
    return canSkills ? "/skills" : "/";
  }
  const n = query.toLowerCase();
  if (n.includes("skill")) {
    return canSkills ? "/skills" : loginHref("/skills");
  }
  if (
    n.includes("doc") ||
    n.includes("srd") ||
    n.includes("quality") ||
    n.includes("library")
  ) {
    if (n.includes("library")) {
      return canDocs ? "/library" : loginHref("/library");
    }
    return canDocs ? "/docgen" : loginHref("/docgen");
  }
  return canDocs ? "/docgen" : canSkills ? "/skills" : "/";
}
