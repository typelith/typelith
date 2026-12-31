// Summaries of what a run measured. Platform independent.

export function spread(values, over = 100) {
  if (!values.length) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = q => +sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(2);
  return { count: sorted.length, median: at(0.5), p99: at(0.99), max: at(1), over100ms: values.filter(v => v > over).length };
}

/** `series` is [{ t: seconds, rssKB, cpuMs }]. */
export function resources(series) {
  if (series.length < 2) return { samples: series.length };
  const first = series[0], last = series.at(-1), seconds = last.t - first.t;
  // Least squares over the second half: the first one is where caches fill.
  const half = series.slice(series.length >> 1), n = half.length;
  const mt = half.reduce((s, p) => s + p.t, 0) / n, mr = half.reduce((s, p) => s + p.rssKB, 0) / n;
  const below = half.reduce((s, p) => s + (p.t - mt) ** 2, 0);
  const slope = below ? half.reduce((s, p) => s + (p.t - mt) * (p.rssKB - mr), 0) / below : 0;
  return {
    samples: series.length, seconds: Math.round(seconds),
    rssStartMB: +(first.rssKB / 1024).toFixed(1), rssEndMB: +(last.rssKB / 1024).toFixed(1),
    rssPeakMB: +(Math.max(...series.map(p => p.rssKB)) / 1024).toFixed(1),
    rssLateSlopeMBPerMin: +(slope * 60 / 1024).toFixed(2),
    cpuPercent: +((last.cpuMs - first.cpuMs) / (seconds * 10)).toFixed(2),
  };
}

/** The lines of LITH_UI_DEBUG=perf: one per frame the compositor drew, the same on every platform. */
export function frameOf(line) {
  const m = /perf frame (\d+) comp (\d+)us total (\d+)us gap (\d+)us/.exec(line);
  return m ? { frame: +m[1], ms: +m[3] / 1000, gapMs: +m[4] / 1000 } : null;
}

export const ERROR_LINE = /panicked|uncaught|unhandled|\b(Type|Range|Reference|Syntax)Error\b|AssertionError|^Error:|fatal/i;
