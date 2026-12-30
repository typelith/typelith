/**
 * Ends the process once everything that it printed is written. A pipe that is read slowly leaves output queued in Node, and
 * `process.exit` alone drops it.
 */
export async function end(code) {
  await Promise.all([process.stdout, process.stderr].map(stream => new Promise(done => stream.write("", done))));
  process.exit(code);
}
