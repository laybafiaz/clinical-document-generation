"use client";

import { useEffect, useState } from "react";
import { subscribeActivity } from "@/lib/client/activity";

// Quick requests finish before the bar appears, so it only shows for something the user waits on.
const SHOW_AFTER_MS = 350;

/** A thin bar across the top of the app while any API request is slow. */
export function ActivityBar() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const stop = subscribeActivity((pending) => {
      window.clearTimeout(timer);
      if (pending > 0) timer = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
      else setVisible(false);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, []);

  if (!visible) return null;
  return (
    <div className="activity-bar" role="progressbar" aria-label="Working" aria-busy="true">
      <span />
    </div>
  );
}
