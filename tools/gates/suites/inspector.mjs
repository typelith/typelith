import { inspectorSuite } from "../../inspector/inspector-e2e.mjs";

export const suites = {
  "compiler/inspector": ({ threads }) => {
    const r = inspectorSuite(threads);
    return { ok: r.status === 0, status: r.status, why: r.error ? `cannot run node: ${r.error.message}` : `exit code ${r.status}`, notRunTests: r.notRun };
  },
};
