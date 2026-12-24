"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { loginHref } from "@/lib/rbac";

export function DocGenLink({
  href = "/docgen",
  className,
  children = "DocGen",
}: {
  href?: string;
  className?: string;
  children?: ReactNode;
}) {
  const { canAccess } = useAuth();
  const allowed = canAccess("docgen");
  return (
    <Link href={allowed ? href : loginHref(href)} className={className}>
      {children}
    </Link>
  );
}
