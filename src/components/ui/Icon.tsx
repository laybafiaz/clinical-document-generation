import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

// Outline icons on a 24 grid, the stroke scaled with the size so it always draws about 1.3px (the style guide:
// 1.2 to 1.4px). Every icon takes its colour from the text around it, and is hidden from screen readers: the
// button or link that holds it carries the words.

const PATHS = {
  arrow: <path d="m9 5 7 7-7 7" />,
  back: <path d="m15 5-7 7 7 7" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  check: <path d="m5 12 4 4L19 6" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </>
  ),
  download: <path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5" />,
  "thumb-up": (
    <>
      <path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />
      <path d="M7 10 11.5 3a2 2 0 0 1 3.6 1.5L14 9h5.2a2 2 0 0 1 2 2.4l-1.5 7.6a2.5 2.5 0 0 1-2.5 2H7" />
    </>
  ),
  "thumb-down": (
    <>
      <path d="M17 14V3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1z" />
      <path d="M17 14 12.5 21a2 2 0 0 1-3.6-1.5L10 15H4.8a2 2 0 0 1-2-2.4L4.3 5a2.5 2.5 0 0 1 2.5-2H17" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={(1.3 * 24) / size}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

// The style guide's AI mark: two columns of three dots.
export function SixDots({ size = 14, className }: { size?: number; className?: string }) {
  const radius = 1.5;
  const gap = size / 3.5;
  const width = gap + radius * 2;
  const height = gap * 2 + radius * 2;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      {[0, 1, 2].flatMap((row) =>
        [0, 1].map((column) => (
          <circle key={`${row}-${column}`} cx={column * gap + radius} cy={row * gap + radius} r={radius} />
        )),
      )}
    </svg>
  );
}

// The style guide's send icon.
export function SendIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12.7487 1.25252L6.36651 7.63338M8.47937 12.6494C8.50154 12.7046 8.54007 12.7517 8.58979 12.7844C8.63952 12.8171 8.69806 12.8338 8.75755 12.8323C8.81705 12.8308 8.87466 12.8111 8.92264 12.7759C8.97063 12.7407 9.0067 12.6916 9.026 12.6354L12.818 1.55241C12.8367 1.50072 12.8402 1.44479 12.8283 1.39116C12.8163 1.33752 12.7893 1.2884 12.7504 1.24954C12.7116 1.21068 12.6625 1.1837 12.6088 1.17174C12.5552 1.15978 12.4992 1.16334 12.4475 1.18201L1.36327 4.97354C1.30697 4.99284 1.25793 5.02891 1.22272 5.07689C1.18751 5.12487 1.16782 5.18247 1.1663 5.24196C1.16477 5.30145 1.18148 5.35998 1.21419 5.4097C1.2469 5.45942 1.29403 5.49794 1.34927 5.5201L5.97549 7.37504C6.12174 7.43358 6.25462 7.52114 6.36611 7.63241C6.4776 7.74369 6.5654 7.87639 6.62422 8.02252L8.47937 12.6494Z" />
    </svg>
  );
}
