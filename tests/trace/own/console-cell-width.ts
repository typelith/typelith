// Arrays are laid out in columns by the cells that a character takes in a terminal, not by its code units.
console.log(["中文中文", "中", "中文", "中文中", "中", "中文中文中文", "中", "中文"]);
console.log(["😀", "a", "bb", "ccc", "é", "e\u0301", "👩\u200d💻", "z"]);
console.log(["a", "bb", "ccc", "dddd", "eeeee", "f", "g", "h"]);
console.log(["ａｂ", "ﾊﾝ", "한국", "®", "❤", "☀\ufe0f", "\u00ad", "ไทย", "עברית", "αβγ", "—", "𝒳"]);
console.log(Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x4e00 + i).repeat(i % 4)));
