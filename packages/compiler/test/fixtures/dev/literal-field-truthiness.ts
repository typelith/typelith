const options = { enabled: true } as const;
function disable(o: { enabled: boolean }): void { o.enabled = false; }
disable(options);
console.log(options.enabled ? 1 : 0, !options.enabled, options.enabled && 3, options.enabled || 4);

let mode: "before" | "after" = "before";
function advance(): void { mode = "after"; }
if (mode === "before") {
  advance();
  console.log((mode as string) === "before");
}
