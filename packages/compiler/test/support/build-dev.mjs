import { link } from "../../src/driver/toolchain/link.ts";
import { compileDevObjects } from "../../src/driver/pipeline.ts";

export async function buildDev(input) {
  const { units, objects } = await compileDevObjects(input);
  await link(input.host, input.toolchain, objects, input.output, input.manifest.links, input.manifest.lineTables === true && input.toolchain.dsymutil !== undefined);
  return { units, objects, output: input.output };
}
