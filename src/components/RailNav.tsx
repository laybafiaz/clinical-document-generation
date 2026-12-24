"use client";

import Link from "next/link";
import { KnowledgeMenu } from "./knowledge/KnowledgeMenu";
import { Icon } from "./ui/Icon";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/contexts/AuthContext";
import type { NavArea } from "@/lib/rbac";

export const NAV_ITEMS: {
  href: string;
  label: string;
  area: NavArea;
  isActive: (pathname: string) => boolean;
  icon: ReactNode;
}[] = [
  {
    href: "/",
    label: "Home",
    area: "home",
    isActive: (pathname) => pathname === "/",
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <polyline points="9 22 9 12 15 12 15 22" />
      </svg>
    ),
  },
  {
    href: "/docgen",
    label: "DocGen",
    area: "docgen",
    isActive: (pathname) => pathname.startsWith("/docgen"),
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
    ),
  },
  {
    href: "/skills",
    label: "Skill Studio",
    area: "skills",
    isActive: (pathname) => pathname.startsWith("/skills"),
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </svg>
    ),
  },
  {
    href: "/knowledge",
    label: "Knowledge",
    area: "knowledge",
    isActive: (pathname) => pathname.startsWith("/knowledge"),
    icon: <Icon name="search" size={18} />,
  },
];

export function visibleNav(user: { persona?: string } | null | undefined, canAccess: (area: NavArea) => boolean) {
  return NAV_ITEMS.filter(
    (item) =>
      Boolean(user) &&
      (canAccess(item.area) ||
        (item.area === "knowledge" &&
          ["knowledge-review", "knowledge-standards", "knowledge-benchmarks"].some((area) =>
            canAccess(area as NavArea),
          ))),
  );
}

const NAV_COLLAPSED_KEY = "docforge-nav-collapsed";

export function RailNav() {
  const { user, canAccess } = useAuth();
  const pathname = usePathname();
  // The rail renders only after the client session check, so localStorage is available here.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(NAV_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.style.setProperty("--nav-w", collapsed ? "76px" : "196px");
  }, [collapsed]);

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(NAV_COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }

  const items = visibleNav(user, canAccess);

  return (
    <nav
      aria-label="Primary"
      className={`relative z-40 flex shrink-0 flex-col self-stretch overflow-visible border-r border-hairline bg-white px-2 pb-3 pt-3.5 transition-[width,min-width,max-width] duration-300 ease-out ${
        collapsed ? "w-[76px] min-w-[76px] max-w-[76px]" : "w-[196px] min-w-[196px] max-w-[196px]"
      }`}
    >
      <div
        className={`mb-3 flex h-9 w-full items-center justify-between rounded-xl border px-1.5 transition-colors duration-300 ease-out ${
          collapsed ? "border-[#e5e7eb]" : "border-transparent"
        }`}
      >
        <Link href="/" aria-label="DocGen" title="DocGen" className="flex h-7 items-center">
          <span
            className="block overflow-hidden text-[15px] font-semibold tracking-tight text-[#111] transition-[width] duration-300 ease-out"
            style={{ width: collapsed ? 14 : 72 }}
          >
            {collapsed ? "D" : "DocGen"}
          </span>
        </Link>
        <button
          type="button"
          className="flex h-7 w-7 shrink-0 items-center justify-center text-[#9ca3af] transition-colors hover:text-[#111]"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand menu" : "Collapse menu"}
          onClick={toggleCollapsed}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            {collapsed ? <polyline points="9 6 15 12 9 18" /> : <polyline points="15 6 9 12 15 18" />}
          </svg>
        </button>
      </div>

      {items.map((item) => {
        const active = item.isActive(pathname);
        const label = item.label;
        if (item.area === "knowledge") return <KnowledgeMenu key={item.href} collapsed={collapsed} />;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            aria-label={label}
            title={label}
            className={`mb-0.5 flex items-center overflow-hidden whitespace-nowrap rounded-lg py-2 text-[13px] transition-[padding] duration-300 ease-out [&>svg]:shrink-0 ${
              collapsed ? "px-[21px]" : "px-2.5"
            } ${
              active
                ? "bg-[#f3f4f6] font-semibold text-ink"
                : "font-medium text-[#374151] hover:bg-[#f3f4f6] hover:text-ink"
            }`}
          >
            {item.icon}
            <span
              className={`overflow-hidden whitespace-nowrap transition-all duration-300 ease-out ${
                collapsed ? "ml-0 max-w-0 opacity-0" : "ml-2.5 max-w-[8rem] opacity-100"
              }`}
            >
              {label}
            </span>
          </Link>
        );
      })}

      <p
        className={`mt-auto pt-3 text-center text-[11px] font-medium text-[#9ca3af] ${collapsed ? "px-0" : "px-1"}`}
        title={`Build ${process.env.NEXT_PUBLIC_BUILD_ID || "local"}`}
      >
        {collapsed ? "v" : `v${process.env.NEXT_PUBLIC_APP_VERSION || "0.1"}`}
      </p>
    </nav>
  );
}
