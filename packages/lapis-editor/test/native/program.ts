// The native editor in one program, built once for program.test.mjs. Each case has a section of the output; one that throws does not
// take the next with it.
import { contract } from "./driver.ts"
import { counters } from "./counters.ts"
import { lifecycle } from "./lifecycle.ts"
import { ranges } from "./ranges.ts"

for (const [name, run] of [["ranges", ranges], ["contract", contract], ["lifecycle", lifecycle], ["counters", counters]] as const) {
  console.log("=== " + name)
  try {
    run()
    console.log("=== passed")
  } catch (error) {
    console.log("=== failed " + (error instanceof Error ? error.message : String(error)))
  }
}
