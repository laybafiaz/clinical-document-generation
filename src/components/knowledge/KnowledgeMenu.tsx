"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Popover } from "../ui/Popover";
import { Icon } from "../ui/Icon";
export function KnowledgeMenu({ collapsed }: { collapsed: boolean }) {
  const { canAccess } = useAuth(),
    path = usePathname(),
    anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const items = [
    { href: "/knowledge/sources", label: "Sources", area: "knowledge" as const },
    { href: "/knowledge/standards", label: "Standards", area: "knowledge-standards" as const, alpha: true },
    ...(["style", "compliance", "legal"] as const).map((area) => ({
      href: `/knowledge/standards/${area}`,
      label: area[0].toUpperCase() + area.slice(1),
      area: "knowledge-standards" as const,
      alpha: true,
    })),
    { href: "/knowledge/quality/review", label: "Review", area: "knowledge-review" as const },
    { href: "/knowledge/quality/benchmarks", label: "Benchmarks", area: "knowledge-benchmarks" as const },
  ].filter((item) => canAccess(item.area));
  const menu = (
    <div
      className="knowledge-menu"
      role="menu"
      aria-label="Knowledge navigation"
      onKeyDown={(e) => {
        const links = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
        const at = links.indexOf(document.activeElement as HTMLElement);
        let next = at;
        if (e.key === "ArrowDown") next = (at + 1) % links.length;
        else if (e.key === "ArrowUp") next = (at + links.length - 1) % links.length;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = links.length - 1;
        else return;
        e.preventDefault();
        links[next]?.focus();
      }}
    >
      {items.map((item) => (
        <div key={item.href}>
          {item.label === "Review" && <p className="knowledge-menu-heading">Quality</p>}
          <Link
            role="menuitem"
            aria-current={path === item.href ? "page" : undefined}
            href={item.href}
            onClick={() => setOpen(false)}
            className={path === item.href ? "active" : ""}
          >
            {item.label}
            {"alpha" in item && item.alpha && <span className="knowledge-alpha">ALPHA</span>}
          </Link>
        </div>
      ))}
    </div>
  );
  return (
    <div>
      <button
        ref={anchor}
        type="button"
        className="knowledge-menu-trigger"
        aria-label="Knowledge"
        aria-expanded={collapsed ? open : true}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="search" size={18} />
        {!collapsed && "Knowledge"}
      </button>
      {collapsed ? (
        <Popover open={open} anchorRef={anchor} label="Knowledge navigation" onClose={() => setOpen(false)}>
          {menu}
        </Popover>
      ) : (
        menu
      )}
    </div>
  );
}
