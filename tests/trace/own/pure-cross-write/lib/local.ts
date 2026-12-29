let count = 0;
count += 2;
count = count * 3;
let log = "";
for (let i = 0; i < 3; i++) log += i;
export const total = count;
export function trail(): string { return log + count; }
