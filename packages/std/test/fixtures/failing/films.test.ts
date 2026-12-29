import { after, afterEach, beforeEach, test } from "lith:test";

class Conflict extends Error {
  override name = "Conflict";
  code = "E_CONFLICT";
}

beforeEach(() => console.log("start"));
afterEach(() => console.log("end"));
after(() => console.log("finish"));

test("first", () => {});
test("duplicate film", async () => {
  await Promise.resolve();
  throw new Conflict("conflict", { cause: "duplicate title" });
});
test("last", () => {});
