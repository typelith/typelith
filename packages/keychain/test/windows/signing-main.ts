import { argv } from "lith:process";
import { concurrent, remove, roundTrip } from "../signing.js";
const [step, id] = argv.slice(2);
if (step === "create") console.log(await concurrent(id!));
if (step === "get") console.log(await roundTrip(id!, false));
if (step === "delete") console.log(await remove(id!));
