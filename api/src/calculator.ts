import { FORMATIONS, planLaunches, RECHARGES_PER_CUBE } from "../../web/lib/depot.ts";
import { badRequest, positiveInteger } from "./http.ts";

const MAX_LAUNCHES = 1_000_000;

/** The site's Calculator, stopping short of exchanging Cubes for Qredits or pricing them in dollars. */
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
    cubes: { nanobot_refreshes: plan.refreshCubes, energy_refreshes: plan.rechargeCubes, total: plan.refreshCubes + plan.rechargeCubes },
    ordnance: plan.ordnance && { name: plan.ordnance.name, quantity: launches, qredits: plan.qredits },
  };
}

const MAX_REFRESHES = 10_000_000;

/** Cubes for refreshes counted directly, without a formation. */
export function refreshCubes(params: URLSearchParams) {
  const count = (name: string) => (params.has(name) ? positiveInteger(params.get(name), name, MAX_REFRESHES) : 0);
  const nanobot = count("nanobot_refreshes");
  const energy = count("energy_refreshes");
  if (nanobot + energy === 0) throw badRequest("invalid_parameter", "Send nanobot_refreshes, energy_refreshes or both.");
  // One Cube makes one nanobot refresh.
  const cubes = { nanobot_refreshes: nanobot, energy_refreshes: Math.ceil(energy / RECHARGES_PER_CUBE) };
  return { nanobot_refreshes: nanobot, energy_refreshes: energy, cubes: { ...cubes, total: cubes.nanobot_refreshes + cubes.energy_refreshes } };
}
