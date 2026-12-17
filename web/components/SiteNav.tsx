"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const PAGES = [
  { href: "/", label: "Map" },
  { href: "/atlantis/", label: "Atlantis" },
  { href: "/leaderboards/", label: "Leaderboards" },
  { href: "/players/", label: "Players" },
  { href: "/calculator/", label: "Calculator" },
  { href: "/query/", label: "Query" },
  { href: "/api/", label: "API" },
];

const trimSlash = (path: string) => path.replace(/\/+$/, "");

export function SiteNav() {
  const here = trimSlash(usePathname() ?? "");
  return (
    <nav className="site-nav" aria-label="Pages">
      {PAGES.map((page) => (
        <Link
          key={page.href}
          href={page.href}
          // Without this every page downloads every other page's code, the map's included.
          prefetch={false}
          aria-current={here === trimSlash(page.href) ? "page" : undefined}
        >
          {page.label}
        </Link>
      ))}
      <a href="https://github.com/FeatherAnalytics/znhstry" target="_blank" rel="noopener" aria-label="Source on GitHub">
        <svg width={12} height={12} viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.63 7.63 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
        </svg>
      </a>
    </nav>
  );
}
