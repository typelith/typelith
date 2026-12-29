export type Missing = "warn" | "error" | "source";

export function missingPolicy(value: unknown): Missing | undefined {
  if (value === undefined || value === "warning" || value === "warn") return "warn";
  if (value === "error" || value === "source") return value;
  return undefined;
}
