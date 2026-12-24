"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NotificationBell } from "@/components/NotificationBell";
import { receivesNotifications } from "@/components/notifications";
import { NAV_ITEMS, visibleNav } from "@/components/RailNav";
import { WorkspaceSearch } from "@/components/WorkspaceSearch";
import { useAuth } from "@/contexts/AuthContext";
import { usePageName } from "@/lib/pageName";

// `named` is the name the page gave itself (an open document's title), shown as its last crumb.
export function crumbs(
  pathname: string,
  persona?: string | null,
  named?: string | null,
): { href: string; label: string }[] {
  const items = [{ href: "/", label: "Home" }];
  if (pathname.startsWith("/docgen")) {
    items.push({ href: "/docgen", label: "DocGen" });
    if (pathname === "/docgen/new") items.push({ href: "/docgen/new", label: "New document" });
    else if (pathname !== "/docgen") items.push({ href: pathname, label: "Document" });
  } else if (pathname.startsWith("/skills")) {
    const library = persona === "document-creator" || persona === "business-admin";
    items.push({ href: "/skills", label: "Skill Studio" });
    if (!library && pathname === "/skills/new") items.push({ href: "/skills/new", label: "New skill" });
    else if (!library && pathname.startsWith("/skills/sessions/")) items.push({ href: pathname, label: "Session" });
    else if (pathname !== "/skills") items.push({ href: pathname, label: "Skill" });
  } else if (pathname.startsWith("/knowledge")) {
    items.push({ href: "/knowledge", label: "Knowledge" });
    if (pathname.startsWith("/knowledge/sources")) {
      items.push({ href: "/knowledge/sources", label: "Sources" });
      if (pathname === "/knowledge/sources/search") items.push({ href: pathname, label: "Search" });
      else if (pathname !== "/knowledge/sources") items.push({ href: pathname, label: named || "Source" });
    }
    if (pathname.startsWith("/knowledge/standards")) {
      items.push({ href: "/knowledge/standards", label: "Standards" });
      const area = pathname.split("/")[3];
      if (area) items.push({ href: pathname, label: area[0].toUpperCase() + area.slice(1) });
    }
    if (pathname.startsWith("/knowledge/quality")) {
      items.push({ href: "/knowledge/quality", label: "Quality" });
      const area = pathname.split("/")[3];
      if (area) items.push({ href: pathname, label: area[0].toUpperCase() + area.slice(1) });
    }
  } else if (pathname.startsWith("/library")) {
    items.push({ href: "/library", label: "Library" });
  } else if (pathname.startsWith("/playground")) {
    items.push({ href: "/playground", label: "Sources" });
    if (pathname !== "/playground") items.push({ href: pathname, label: named || "Document" });
  } else if (pathname.startsWith("/notifications")) {
    items.push({ href: "/notifications", label: "Notifications" });
  }
  return items;
}

const ADMIN_PAGES: [string, string][] = [
  ["/admin/users/new", "New user"],
  ["/admin/users", "Users"],
  ["/admin/reports/users", "User report"],
  ["/admin/reports/skills", "Skill usage"],
  ["/admin/audit", "Audit trail"],
];

/** The browser tab reads "DocGen - <the side-nav item that is highlighted>". */
export function pageTitle(pathname: string): string {
  const nav = NAV_ITEMS.find((item) => item.isActive(pathname));
  const admin = ADMIN_PAGES.find(([prefix]) => pathname.startsWith(prefix));
  const label = nav?.label ?? admin?.[1] ?? (pathname.startsWith("/notifications") ? "Notifications" : "Home");
  // The DocGen item holds the documents; "DocGen - DocGen" would say nothing.
  return `DocGen - ${label === "DocGen" ? "Documents" : label}`;
}

export function AppTopbar() {
  const { user, signOut, canAccess } = useAuth();
  const pathname = usePathname();
  const named = usePageName(pathname);
  const trail = crumbs(pathname, user?.persona, named);
  const navItems = visibleNav(user, canAccess);
  const title = pageTitle(pathname);

  useEffect(() => {
    document.title = title;
  }, [title]);

  return (
    // Three columns, the outer two of equal width, so the search bar sits in the same place on every page however
    // long the breadcrumb is.
    <header className="relative z-40 grid h-14 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-hairline bg-white px-5">
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center text-[13px] font-medium text-muted">
        {trail.map((c, i) => {
          const last = i === trail.length - 1;
          return (
            <span key={c.href + i} className={last ? "flex min-w-0 items-center" : "flex shrink-0 items-center"}>
              {i > 0 && <span className="mx-1.5 text-faint">/</span>}
              {last ? (
                <span title={c.label} className="truncate font-semibold text-ink">{c.label}</span>
              ) : (
                <Link
                  href={c.href}
                  className="font-medium text-[#6b38fb] no-underline hover:text-[#5529e0] hover:no-underline"
                >
                  {c.label}
                </Link>
              )}
            </span>
          );
        })}
      </nav>

      {canAccess("knowledge") || canAccess("skills") || canAccess("docgen") ? (
        <div className="flex justify-center lg:w-[360px] lg:min-w-[240px]">
          <WorkspaceSearch />
        </div>
      ) : (
        <div />
      )}

      <div className="flex shrink-0 items-center justify-end gap-2">
        {receivesNotifications(user?.persona) && <NotificationBell />}
        {user && (
          <div className="group/account relative">
            <button
              type="button"
              className="flex items-center gap-2.5 rounded-full border border-hairline bg-white py-1 pr-3.5 pl-1"
              aria-haspopup="menu"
            >
              <span className="grid h-7 w-7 place-items-center rounded-full bg-[#111] text-[10px] font-bold text-white">
                {user.initials}
              </span>
              <span className="hidden min-w-0 text-left sm:grid">
                <strong className="truncate text-[12px] font-semibold">{user.name}</strong>
                <span className="truncate text-[11px] text-muted">{user.role}</span>
              </span>
            </button>
            <div className="invisible absolute right-0 top-full z-40 pt-1 group-hover/account:visible group-focus-within/account:visible">
              <div role="menu" aria-label="Account" className="w-52 rounded-xl border border-hairline bg-white py-1">
                {navItems.map((item) => {
                  const active = item.isActive(pathname);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      role="menuitem"
                      aria-current={active ? "page" : undefined}
                      className={`flex items-center gap-2.5 px-3 py-2 text-[13px] no-underline ${
                        active
                          ? "bg-[#f3f4f6] font-semibold text-ink"
                          : "font-medium text-[#374151] hover:bg-[#f3f4f6] hover:text-ink"
                      }`}
                    >
                      {item.icon}
                      {item.label}
                    </Link>
                  );
                })}
                <div className="my-1 border-t border-hairline" />
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center px-3 py-2 text-left text-[13px] font-medium text-[#374151] hover:bg-[#f3f4f6] hover:text-ink"
                  onClick={() => {
                    void signOut();
                  }}
                >
                  Sign Out
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
