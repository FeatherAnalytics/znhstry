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

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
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

export function oneOf<T extends string>(raw: string, name: string, allowed: readonly T[]): T {
  const match = allowed.find((value) => value === raw);
  if (match === undefined) throw badRequest("invalid_parameter", `${name} must be one of: ${allowed.join(", ")}.`);
  return match;
}

export const flag = (params: URLSearchParams, name: string): boolean =>
  oneOf(params.get(name) ?? "false", name, ["true", "false"]) === "true";

export async function jsonObject(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("invalid_body", "The body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}
