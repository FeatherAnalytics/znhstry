export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const badRequest = (message: string, code = "invalid_parameter"): ApiError => new ApiError(400, code, message);

export const notReady = (): ApiError => new ApiError(503, "not_ready", "The data is being loaded. Try again in a few minutes.");

export function json(body: unknown, status = 200, headers: Record<string, string> = { "cache-control": "no-store" }): Response {
  // Open to any site: the data is public and nothing here acts on anyone's behalf.
  return Response.json(body, { status, headers: { ...headers, "access-control-allow-origin": "*" } });
}

export function wholeNumber(raw: string | null, name: string, max: number, min = 1): number {
  const value = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(value >= min && value <= max)) throw badRequest(`${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

/** The allowed value that matches, in any case. */
export function oneOf<T extends string>(raw: string, name: string, allowed: readonly T[]): T {
  const wanted = raw.trim().toLowerCase();
  const match = allowed.find((value) => value.toLowerCase() === wanted);
  if (match === undefined) throw badRequest(`${name} must be one of: ${allowed.join(", ")}.`);
  return match;
}

export const optionalNumber = (params: URLSearchParams, name: string, max: number, min = 1): number | null =>
  params.has(name) ? wholeNumber(params.get(name), name, max, min) : null;

export const optionalOne = <T extends string>(params: URLSearchParams, name: string, allowed: readonly T[]): T | null =>
  params.has(name) ? oneOf(params.get(name)!, name, allowed) : null;

/** A comma-separated parameter, each value once. Empty when it was not sent. */
export const listOf = <T extends string>(params: URLSearchParams, name: string, allowed: readonly T[]): T[] =>
  params.has(name) ? [...new Set(params.get(name)!.split(",").map((item) => oneOf(item, name, allowed)))] : [];

/** A plain decimal such as 25 or 0.5. `Number` alone would also take 0x10 and 1e3. */
export function decimal(raw: string | null, name: string): number {
  if (raw === null || !/^-?\d+(\.\d+)?$/.test(raw)) throw badRequest(`${name} must be a number, such as 25 or 0.5.`);
  return Number(raw);
}

export const flag = (params: URLSearchParams, name: string): boolean => optionalOne(params, name, ["true", "false"]) === "true";

export const sortOrder = (params: URLSearchParams, byDefault: "asc" | "desc"): "asc" | "desc" =>
  optionalOne(params, "order", ["asc", "desc"]) ?? byDefault;

const DEFAULT_LIMIT = 100;

/** How many rows to return: `limit`, or as many as `max` with `all=true`. */
export function rowLimit(params: URLSearchParams, max: number): { all: boolean; limit: number } {
  const all = flag(params, "all");
  if (all && params.has("limit")) throw badRequest("Send limit or all, not both.");
  return { all, limit: all ? max : (optionalNumber(params, "limit", max) ?? DEFAULT_LIMIT) };
}

/** A misspelled or repeated parameter would otherwise be ignored and return something that looks like an answer. */
export function allowOnly(params: URLSearchParams, allowed: readonly string[]): void {
  const given = [...params.keys()];
  const unknown = given.find((name) => !allowed.includes(name));
  if (unknown !== undefined) throw badRequest(`There is no ${unknown} parameter. Allowed here: ${allowed.join(", ")}.`);
  const repeated = given.find((name, i) => given.indexOf(name) !== i);
  if (repeated !== undefined) throw badRequest(`Send ${repeated} once.`);
}
