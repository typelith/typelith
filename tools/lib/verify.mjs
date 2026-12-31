/** LITH_VERIFY with `words` beside those that the caller has set: a tool that asks for one check must not end the others. */
export function verifying(words, env = process.env) {
  return { LITH_VERIFY: [...new Set([...(env.LITH_VERIFY ?? "").split(",").filter(Boolean), ...words])].join(",") };
}
