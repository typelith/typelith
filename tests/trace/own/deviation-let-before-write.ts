// @deviation: #29 — Node reads undefined before the first assignment.
class Box { value = 42; }

function attempt(read: () => Box): void {
  try {
    console.log(read().value);
  } catch (error) {
    console.log(error instanceof ReferenceError, error instanceof TypeError);
  }
}

let globalBox: Box;
function readGlobal(): Box { return globalBox; }
attempt(readGlobal);
globalBox = new Box();
attempt(readGlobal);

function run(init: boolean): void {
  let local: Box;
  const read = () => local;
  if (init) local = new Box();
  attempt(read);
}
run(false);
run(true);
