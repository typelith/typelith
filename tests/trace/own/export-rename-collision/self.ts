// a module importing its own public name
import { X as Y } from "./self";
function X(): string { return "local X"; }
function Z(): string { return "local Z"; }
export { Z as X };
export function viaSelf(): string { return Y() + " / " + X(); }
