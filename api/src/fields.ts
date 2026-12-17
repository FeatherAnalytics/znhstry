import { badRequest, isRow, type Row } from "./http.ts";

/** Dotted names split into paths, or null when the caller wants the default response. */
export type Fields = string[][] | null;

export function parseFields(raw: unknown): Fields {
  if (raw === undefined || raw === null) return null;
  const names = typeof raw === "string" ? raw.split(",") : raw;
  if (!Array.isArray(names) || names.length === 0 || !names.every((name) => typeof name === "string" && name.trim())) {
    throw badRequest("invalid_parameter", "fields must be a comma-separated list of names.");
  }
  return names.map((name) => name.trim().split("."));
}

/** Whether a top-level field was asked for by name, so a handler can skip loading one that was not. */
export const names = (fields: Fields, field: string): boolean => fields?.some(([first]) => first === field) ?? false;

/** Copies the value at a path such as activity, swarm, net, keeping its nesting. */
function copyPath(from: Row, to: Row, path: string[], depth = 0): void {
  const name = path[depth];
  if (!Object.hasOwn(from, name)) {
    throw badRequest("invalid_parameter", `There is no ${path.join(".")} field here. Use: ${Object.keys(from).join(", ")}.`);
  }
  const value = from[name];
  if (depth === path.length - 1 || value === null) {
    to[name] = value;
  } else if (isRow(value)) {
    // Already there whole when the parent was asked for too; writing into it would change the source row.
    if (to[name] !== value) copyPath(value, (to[name] ??= {}) as Row, path, depth + 1);
  } else {
    throw badRequest("invalid_parameter", `${name} has no fields inside it, so ${path.join(".")} is not one.`);
  }
}

function pick(row: Row, fields: string[][]): Row {
  const picked: Row = {};
  for (const path of fields) copyPath(row, picked, path);
  return picked;
}

function omit(row: Row, names: readonly string[]): Row {
  return Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));
}

export interface Shape {
  /** Where a list response keeps its rows; `fields` then picks from each row and the rest stays. */
  rows?: readonly string[];
  /** Left out unless `fields` names them. */
  onRequest?: readonly string[];
}

export function shapeResponse(result: Row, fields: Fields, { rows = [], onRequest = [] }: Shape): Row {
  if (!fields && onRequest.length === 0) return result;
  const shape = (row: Row): Row => (fields ? pick(row, fields) : omit(row, onRequest));
  const list = rows.find((name) => name in result);
  return list ? { ...result, [list]: (result[list] as Row[]).map(shape) } : shape(result);
}
