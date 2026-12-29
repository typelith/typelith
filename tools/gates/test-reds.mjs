// What kind of red a failed test is, so that a time limit is not mistaken for a wrong result, nor the other way round. The kind
// never changes the verdict. Whatever is not known to be a limit counts as a wrong result.
//   assertion   the program did something else than expected
//   error       anything else that was thrown
//   crash       the file ended without telling of a failed test
//   build       a build ran past its limit             (packages/compiler/test/support/build-program.mjs)
//   program     a built program ran past its limit     (the same)
//   process     another child process ran past its limit
//   wait        an output or a state did not come in time, or the test ran past its own limit
//   not-ended   processes were still there after they had been told to end, or the file ran past the limit of the gate

const LIMITS = [
  ['build', /^the build \(not the program\) ran past its limit/m],
  ['program', /^the program \(not its build\) ran past its limit/],
  ['not-ended', /^process group \d+ (?:never closed|closed but kept members) \d+ ms after /],
  ['wait', /^timeout waiting for /],
];

function kindOf(error) {
  if (error?.code === 'ERR_ASSERTION') return 'assertion'; // it may quote any of the texts below
  const message = String(error?.message ?? error);
  for (const [kind, text] of LIMITS) if (text.test(message)) return kind;
  if (error?.code === 'ETIMEDOUT' && String(error.syscall).startsWith('spawnSync')) return 'process';
  return 'error';
}

/** The kind of `error` (the `details.error` of a `test:fail` event) and its first line; undefined when another test is what failed. */
export function redOf(error) {
  if (error.failureType === 'subtestsFailed' || String(error.message).includes('did not finish before its parent')) return undefined;
  if (error.failureType === 'testTimeoutFailure') return { kind: 'wait', text: error.message };
  let cause = error.cause ?? error;
  // `await using`: what the test threw is `suppressed`, what stopping its process threw comes on top of it
  const also = [];
  while (cause?.suppressed !== undefined && cause.error !== undefined) {
    also.push(kindOf(cause.error));
    cause = cause.suppressed;
  }
  const lines = String(cause?.message ?? cause).trim().split('\n');
  const text = lines.find(l => l.includes('ran past its limit')) ?? lines[0];
  return { kind: [kindOf(cause), ...also].join('+'), text: text.slice(0, 300) };
}

/** `wait 6, assertion 3`, the most frequent first. */
export function redsText(kinds) {
  return Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(k => k.join(' ')).join(', ');
}
