// Runtime of <Trans>: the message function returns a string as usual, with tags encoded as the marks U+FDD0 index U+FDD1 content U+FDD2 (Unicode noncharacters,
// as TAG_* in compiler/icu.mjs). rich splits the text at the marks into children of the host: tag i goes to elements[i] (the element at the call site,
// with its content replaced by the part inside the tag in the translation).
export type Child<T> = string | T | readonly Child<T>[];

const OPEN = 0xfdd0, MID = 0xfdd1, CLOSE = 0xfdd2;

/** An element at the call site: takes the content inside the tag and returns the element. */
export type RichElement<T> = (children: T) => T;

class Frame<T> {
  readonly parts: T[] = [];
  readonly index: number;
  constructor(index: number) { this.index = index; }
}

/** Splits a rich message. Without tags it is the original string. */
export function rich<T>(text: string, elements: readonly RichElement<T>[], child: (value: string | readonly T[]) => T): T {
  const stack: Frame<T>[] = [new Frame<T>(-1)];
  let start = 0;
  let i = 0;
  const push = (end: number): void => {
    if (end > start) stack[stack.length - 1]!.parts.push(child(text.slice(start, end)));
  };
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === OPEN) {
      push(i);
      let j = i + 1;
      let index = 0;
      while (j < text.length && text.charCodeAt(j) !== MID) {
        index = index * 10 + (text.charCodeAt(j) - 48);
        j++;
      }
      stack.push(new Frame<T>(index));
      i = j + 1;
      start = i;
    } else if (c === CLOSE) {
      push(i);
      const frame = stack.pop()!;
      const inner = frame.parts.length === 1 ? frame.parts[0]! : child(frame.parts);
      const element = elements[frame.index];
      stack[stack.length - 1]!.parts.push(element === undefined ? inner : element(inner));
      i++;
      start = i;
    } else i++;
  }
  push(text.length);
  const top = stack[0]!.parts;
  return top.length === 1 ? top[0]! : child(top);
}

/** Mark characters in a text value become U+FFFD (values cannot forge tags). */
export function plain(text: string): string {
  let out = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === OPEN || c === MID || c === CLOSE) {
      out += text.slice(start, i) + '�';
      start = i + 1;
    }
  }
  return start === 0 ? text : out + text.slice(start);
}
