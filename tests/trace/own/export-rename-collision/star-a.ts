// a helper that is not exported: `export *` must not see it
function helper(): string { return "private helper"; }
export function useHelper(): string { return helper(); }
