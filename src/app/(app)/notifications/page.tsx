"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { NotificationInbox } from "@/components/NotificationInbox";
import { receivesNotifications } from "@/components/notifications";
import { useAuth } from "@/contexts/AuthContext";

export default function NotificationsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const allowed = receivesNotifications(user?.persona);

  useEffect(() => {
    if (user && !allowed) router.replace("/");
  }, [user, allowed, router]);

  if (!allowed) return null;
  return <NotificationInbox />;
}
