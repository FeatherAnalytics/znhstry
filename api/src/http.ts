export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (code: string, message: string): ApiError => new ApiError(400, code, message);

/** Open to any site: the data is public and nothing here acts on anyone's behalf. */
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...CORS, ...headers } });
}

export function positiveInteger(raw: unknown, name: string, max: number): number {
  const value = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw badRequest("invalid_parameter", `${name} must be a whole number from 1 to ${max}.`);
  }
  return value;
}

/** A misspelled name would otherwise be ignored and return something that looks like an answer. */
export function allowOnly(given: string[], allowed: readonly string[]): void {
  const unknown = given.find((name) => !allowed.includes(name));
  if (unknown !== undefined) {
    throw badRequest("invalid_parameter", `There is no ${unknown} parameter. Allowed here: ${allowed.join(", ") || "none"}.`);
  }
}

/** The allowed value that matches, in any case. */
export function oneOf<T extends string>(raw: string, name: string, allowed: readonly T[]): T {
  const wanted = raw.trim().toLowerCase();
  const match = allowed.find((value) => value.toLowerCase() === wanted);
  if (match === undefined) throw badRequest("invalid_parameter", `${name} must be one of: ${allowed.join(", ")}.`);
  return match;
}

export const listOf = <T extends string>(raw: string, name: string, allowed: readonly T[]): T[] =>
  raw.split(",").map((item) => oneOf(item, name, allowed));

export const flag = (params: URLSearchParams, name: string): boolean =>
  oneOf(params.get(name) ?? "false", name, ["true", "false"]) === "true";

const DEFAULT_LIMIT = 100;

export const sortOrder = (params: URLSearchParams, byDefault: "asc" | "desc"): "asc" | "desc" =>
  oneOf(params.get("order") ?? byDefault, "order", ["asc", "desc"]);

/** How many rows to return: `limit`, or as many as `max` with `all=true`. */
export function rowLimit(params: URLSearchParams, max: number): { all: boolean; limit: number } {
  const all = flag(params, "all");
  if (all && params.has("limit")) throw badRequest("invalid_parameter", "Send limit or all, not both.");
  return { all, limit: all ? max : positiveInteger(params.get("limit") ?? DEFAULT_LIMIT, "limit", max) };
}

export type Row = Record<string, unknown>;

export const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

export async function jsonObject(request: Request): Promise<Row> {
  const body: unknown = await request.json().catch(() => null);
  if (!isRow(body)) throw badRequest("invalid_body", "The body must be a JSON object.");
  return body;
}
