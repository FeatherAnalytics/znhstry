import type { Metadata } from "next";
import { Suspense } from "react";
import LeaderboardsPage from "./LeaderboardsPage";

export const metadata: Metadata = { title: "Zone History · Leaderboards" };

export default function Page() {
  return (
    <Suspense>
      <LeaderboardsPage />
    </Suspense>
  );
}
