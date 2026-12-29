// Custom error subclasses with extra fields.
class AppError extends Error {
  constructor(message: string, public code: number) {
    super(message);
    this.name = "AppError";
  }
}
class NotFound extends AppError {
  constructor(public what: string) {
    super(`${what} not found`, 404);
    this.name = "NotFound";
  }
}
function find(key: string): string {
  if (key === "") throw new AppError("empty key", 400);
  if (key.startsWith("x")) throw new NotFound(key);
  return key.toUpperCase();
}
for (const k of ["abc", "", "xyz"]) {
  try {
    console.log("found", find(k));
  } catch (e) {
    if (e instanceof NotFound) console.log(e.name, e.message, e.code, e.what);
    else if (e instanceof AppError) console.log(e.name, e.message, e.code);
    else console.log("unknown");
  }
}
const err = new NotFound("thing");
console.log(err instanceof NotFound, err instanceof AppError, err instanceof Error, err.message);
