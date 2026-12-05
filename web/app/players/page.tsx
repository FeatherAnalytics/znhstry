import type { Metadata } from "next";
import { Suspense } from "react";
import PlayersPage from "./PlayersPage";

export const metadata: Metadata = { title: "Zone History · Players" };

export default function Page() {
  return (
    <Suspense>
      <PlayersPage />
    </Suspense>
  );
}
