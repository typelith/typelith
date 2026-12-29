// An uncaught custom error escaping after a finally block runs.
class Fatal extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "Fatal";
  }
}
function work(): void {
  try {
    console.log("working");
    throw new Fatal("cannot continue");
  } finally {
    console.log("finally before exit");
  }
}
work();
console.log("never printed");
