// U+FEFF in literals: not JSON whitespace, not dropped by the compiler anywhere in a literal (typescript@7.1.0-beta's client strips a
// leading one from every string it decodes).
function codes(s: string): string {
  let out = s.length + ":";
  for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16) + " ";
  return out;
}
const x = "x";
console.log(codes("﻿1234"), codes('﻿'), codes("\u{feff}a"), codes("\u{00FEFF}"), codes("a﻿"), codes("﻿﻿"));
console.log(codes("﻿raw"), codes(`﻿`), codes(`﻿${x}`), codes(`${x}﻿`), codes(`${x}﻿${x}﻿`), codes(`﻿${x}﻿z`));
console.log(codes("\ud83d﻿"), codes("\\ufeff"), codes("﻿".trim()), codes(" ﻿ ".trim()));
for (const s of ["﻿1234", "1234﻿", " 1", " 1", " 1", "\t\n\r 1 ", "\u000b1", "\u000c1"]) {
  try {
    console.log("ok", JSON.parse(s));
  } catch (e) {
    console.log("threw", e instanceof SyntaxError);
  }
}
