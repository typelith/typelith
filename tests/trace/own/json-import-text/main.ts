// A trailing comma in the file: TypeScript reads it, Node does not.
import data from "./data.json" with { type: "json" };
console.log(data.a);
