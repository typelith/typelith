const bytes = new Float64Array(2);
bytes[1] = 3.5;
const table = new Map<string, number>();
table.set("sample", bytes[1]);
console.log(table.get("sample"), table.size);
