import assert from "node:assert/strict";
import { test } from "node:test";
import { ENDPOINTS } from "../../web/lib/apiDocs.ts";
import { ROUTES } from "../src/index.ts";

test("the published reference names every endpoint and exactly its parameters", () => {
  const documented = ENDPOINTS.map((endpoint) => {
    const path = endpoint.path.replace(/\{\w+\}/, "x");
    const route = ROUTES.find((candidate) => candidate.method === endpoint.method && candidate.path.test(path));
    assert.ok(route, `${endpoint.path} is documented but does not exist`);
    assert.deepEqual(endpoint.parameters.map((p) => p.name).sort(), [...route.accepts].sort(), endpoint.path);
    return route;
  });
  assert.equal(new Set(documented).size, ROUTES.length);
});
