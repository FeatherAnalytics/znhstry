import assert from "node:assert/strict";
import { test } from "node:test";
import { ENDPOINTS } from "../../web/lib/apiDocs.ts";
import { ROUTES } from "../src/index.ts";

test("the published reference names every endpoint and exactly its parameters", () => {
  const documented = ENDPOINTS.map(({ path, parameters }) => [path, parameters.map((parameter) => parameter.name).sort()]);
  const served = ROUTES.map(({ path, accepts }) => [path, [...accepts].sort()]);
  assert.deepEqual(documented.sort(), served.sort());
});
