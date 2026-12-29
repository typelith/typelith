import { assert, test } from "lith:test";
import { markImported } from "demo-ui/api";
import { Box } from "demo-ui/jsx-runtime";

test("screen", () => {
  const node = <Box label="red" />;
  assert(markImported === 1 && node.label === "green", "screen: " + node.label);
});
