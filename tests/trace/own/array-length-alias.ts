// An array whose type is known, written through an alias that shows only its length.
const list = [1, 2, 3];
const sized: { length: number } = list;
sized.length = 1;
console.log(list.join(), sized.length, list.length);
const words: string[] = ["a", "b"], view: { length: number } = words;
view.length--;
console.log(words.join(), view.length);
