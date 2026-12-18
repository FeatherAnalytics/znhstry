import { badRequest } from "./http.ts";

type Row = Record<string, unknown>;

/** Dotted names split into paths, or null when the caller wants the default response. */
export type Fields = string[][] | null;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

export function parseFields(raw: string | null): Fields {
  if (raw === null) return null;
  const names = raw.split(",").map((name) => name.trim());
  if (names.includes("")) throw badRequest("fields must be a comma-separated list of names.");
  return names.map((name) => name.split("."));
}

/** Whether a top-level field was asked for by name, so a handler can skip loading one that was not. */
export const names = (fields: Fields, field: string): boolean => fields?.some(([first]) => first === field) ?? false;

/** Copies the value at a path such as activity, swarm, net, keeping its nesting. */
function copyPath(from: Row, to: Row, path: string[], depth = 0): void {
  const name = path[depth];
  if (!Object.hasOwn(from, name)) {
    throw badRequest(`There is no ${path.join(".")} field here. Use: ${Object.keys(from).join(", ")}.`);
  }
  const value = from[name];
  if (depth === path.length - 1 || value === null) {
    to[name] = value;
  } else if (isRow(value)) {
    // Already there whole when the parent was asked for too. Writing into it would change the source row, so the
    // rest of the path is copied nowhere, only to check that it exists.
    copyPath(value, to[name] === value ? {} : ((to[name] ??= {}) as Row), path, depth + 1);
  } else {
    throw badRequest(`${name} has no fields inside it, so ${path.join(".")} is not one.`);
  }
}

function pick(row: Row, fields: string[][]): Row {
  const picked: Row = {};
  for (const path of fields) copyPath(row, picked, path);
  return picked;
}

const omit = (row: Row, names: readonly string[]): Row => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));

export interface Shape {
  /** Where a list response keeps its rows; `fields` then picks from each row and the rest stays. */
  rows?: string;
  /** Left out unless `fields` names them. */
  onRequest?: readonly string[];
}

export function shapeResponse(result: object, fields: Fields, { rows, onRequest = [] }: Shape): object {
  if (!fields && onRequest.length === 0) return result;
  const shape = (row: Row): Row => (fields ? pick(row, fields) : omit(row, onRequest));
  const response = result as Row;
  return rows ? { ...response, [rows]: (response[rows] as Row[]).map(shape) } : shape(response);
}
