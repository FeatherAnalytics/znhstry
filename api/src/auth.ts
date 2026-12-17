import { ApiError } from "./http.ts";

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function requireKey(request: Request, expected: string | undefined): Promise<void> {
  // An unset secret must not turn into an open API.
  if (!expected) throw new ApiError(500, "not_configured", "The API key is not configured.");
  const given = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? "";
  // Digests, so how long the comparison takes says nothing about the key.
  if ((await sha256(given)) !== (await sha256(expected))) {
    throw new ApiError(401, "unauthorized", "Send the API key as `Authorization: Bearer <key>`.");
  }
}
