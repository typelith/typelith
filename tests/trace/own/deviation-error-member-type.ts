// @deviation: #1 — A member of an error that an interface declares as a string and the program gave as a number throws a TypeError where it is used as a string; JavaScript goes on with the number.
interface Failure extends Error { code: string }
try { throw Object.assign(new Error("text"), { code: 7 }); } catch (e) {
  const failure = e as Failure;
  try { console.log(failure.code.length); } catch (error) { console.log(error instanceof TypeError, (error as Error).message); }
}
