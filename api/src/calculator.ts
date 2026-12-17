import { FORMATIONS, planLaunches } from "../../web/lib/depot.ts";
import { badRequest, positiveInteger } from "./http.ts";

const MAX_LAUNCHES = 1_000_000;

/** The site's Calculator without its Cube and Qredit costs. */
export function calculate(params: URLSearchParams) {
  const wanted = params.get("formation")?.trim().toLowerCase();
  const formation = FORMATIONS.find((candidate) => candidate.name.toLowerCase() === wanted);
  if (!formation) {
    throw badRequest("invalid_parameter", `formation must be one of: ${FORMATIONS.map((f) => f.name).join(", ")}.`);
  }
  const launches = positiveInteger(params.get("launches"), "launches", MAX_LAUNCHES);
  const plan = planLaunches(formation, launches);
  return {
    formation: formation.name,
    launches,
    bots: plan.bots,
    energy: plan.energy,
    nanobot_refreshes: plan.refreshes,
    energy_refreshes: plan.recharges,
  };
}
