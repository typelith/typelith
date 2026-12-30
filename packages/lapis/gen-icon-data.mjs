// The compiler data file is the sole checked-in Lucide source. The source written here is compiled with the others, so this
// runs before tsc.
import {readFileSync,writeFileSync} from 'node:fs';
const data=readFileSync(new URL('../lapis-compiler/data/lucide.txt',import.meta.url),'utf8');
writeFileSync(new URL('src/host/native/icon-data.ts',import.meta.url),'// Generated from the compiler Lucide source; do not edit.\nexport const lucideData = '+JSON.stringify('\n'+data.trim()+'\n')+';\n');
