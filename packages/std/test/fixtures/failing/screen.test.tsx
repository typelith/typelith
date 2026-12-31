import { assert, test } from "lith:test";
import { getItems } from "demo-ui/api";
import { Box } from "demo-ui/jsx-runtime";

test("screen", () => {
  const node = <Box label="red" />;
  assert(getItems().length === 2 && node.label === "green", "screen: " + node.label);
});
