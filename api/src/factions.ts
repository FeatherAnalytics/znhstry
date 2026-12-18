export const FACTIONS = ["legion", "swarm", "faceless"] as const;
/** In the order of QONQR's codes. */
export const CONTROL = ["none", ...FACTIONS] as const;

export type Faction = (typeof FACTIONS)[number];
export type Counts = Record<Faction, number>;

/** One value per faction, in the order responses list them. */
export const perFaction = <T>(of: (faction: Faction) => T): Record<Faction, T> => ({
  swarm: of("swarm"),
  faceless: of("faceless"),
  legion: of("legion"),
});

/** The same SQL columns for each faction. */
export const factionColumns = (column: (faction: Faction) => string): string => FACTIONS.map(column).join(", ");
