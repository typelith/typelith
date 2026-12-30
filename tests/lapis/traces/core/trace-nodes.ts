import type { Element } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { activeElement, nodeState, nodeX, nodeY, nodeW, nodeH, parentOf } from "@lapisui/core/native-test";

export const names: string[] = [];
const handles: number[] = [];

export function reg(name: string): (n: Element) => void {
    return (n: Element): void => {
        names.push(name);
        handles.push(nativeNode(n));
    };
}
export function h(name: string): number {
    return handles[names.indexOf(name)]!;
}
// name of the hit node: a text node counts as its enclosing (named) element
export function nearest(n: number): string {
    for (let a = n; a !== 0; a = parentOf(a)) {
        const k = handles.indexOf(a);
        if (k >= 0)
            return names[k]!;
    }
    return "-";
}
export function exact(n: number): string {
    if (n === 0)
        return "-";
    const k = handles.indexOf(n);
    return k < 0 ? "#" + n : names[k]!;
}
export function state(): void {
    const a = activeElement();
    console.log("active " + exact(a) + (a === 0 ? "" : " state " + (nodeState(a) & 15)));
}

export function absX(n: number): number {
    let x = 0;
    for (let a = n; a !== 0; a = parentOf(a))
        x += nodeX(a);
    return x;
}
export function absY(n: number): number {
    let y = 0;
    for (let a = n; a !== 0; a = parentOf(a))
        y += nodeY(a);
    return y;
}
function dump(absolute: boolean): void {
    for (let k = 0; k < names.length; k++) {
        const n = handles[k]!;
        const x = absolute ? absX(n) : nodeX(n);
        const y = absolute ? absY(n) : nodeY(n);
        console.log(names[k] + " " + x + " " + y + " " + nodeW(n) + " " + nodeH(n));
    }
}
export function dumpRelative(): void {
    dump(false);
}
export function dumpAbsolute(): void {
    dump(true);
}
