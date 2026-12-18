import { FORMATIONS, planLaunches, RECHARGES_PER_CUBE } from "../../web/lib/depot.ts";
import { badRequest, oneOf, optionalNumber, wholeNumber } from "./http.ts";

const MAX_LAUNCHES = 1_000_000;
const MAX_REFRESHES = 10_000_000;

/** The site's Calculator, stopping short of exchanging Cubes for Qredits or pricing them in dollars. */
export function calculate(params: URLSearchParams) {
  const name = oneOf(params.get("formation") ?? "", "formation", FORMATIONS.map((formation) => formation.name));
  const formation = FORMATIONS.find((candidate) => candidate.name === name)!;
  const launches = wholeNumber(params.get("launches"), "launches", MAX_LAUNCHES);
  const plan = planLaunches(formation, launches);
  return {
    formation: name,
    launches,
    bots: plan.bots,
    energy: plan.energy,
    nanobot_refreshes: plan.refreshes,
    energy_refreshes: plan.recharges,
    cubes: { nanobot_refreshes: plan.refreshCubes, energy_refreshes: plan.rechargeCubes, total: plan.refreshCubes + plan.rechargeCubes },
    ordnance: plan.ordnance && { name: plan.ordnance.name, quantity: launches, qredits: plan.qredits },
  };
}

/** Cubes for refreshes counted directly, without a formation. One Cube makes one nanobot refresh. */
export function refreshCubes(params: URLSearchParams) {
  const nanobot = optionalNumber(params, "nanobot_refreshes", MAX_REFRESHES, 0) ?? 0;
  const energy = optionalNumber(params, "energy_refreshes", MAX_REFRESHES, 0) ?? 0;
  if (!params.has("nanobot_refreshes") && !params.has("energy_refreshes")) throw badRequest("Send nanobot_refreshes, energy_refreshes or both.");
  const energyCubes = Math.ceil(energy / RECHARGES_PER_CUBE);
  return {
    nanobot_refreshes: nanobot,
    energy_refreshes: energy,
    cubes: { nanobot_refreshes: nanobot, energy_refreshes: energyCubes, total: nanobot + energyCubes },
  };
}
