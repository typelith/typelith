import {copyFileSync} from 'node:fs';
for (const file of ['dom/dom.d.ts','jsx-types.d.ts','motion/keyframes.d.ts']) copyFileSync(new URL('src/'+file,import.meta.url),new URL('dist/'+file,import.meta.url));
import {readFileSync,writeFileSync} from 'node:fs';
// The compiler data file is the sole checked-in Lucide source.
const data=readFileSync(new URL('../lapis-compiler/data/lucide.txt',import.meta.url),'utf8');
writeFileSync(new URL('dist/host/native/icon-data.js',import.meta.url),'export const lucideData = '+JSON.stringify('\n'+data.trim()+'\n')+';\n');
writeFileSync(new URL('src/host/native/icon-data.ts',import.meta.url),'// Generated from the compiler Lucide source; do not edit.\nexport const lucideData = '+JSON.stringify('\n'+data.trim()+'\n')+';\n');
writeFileSync(new URL('dist/package.json',import.meta.url),JSON.stringify({type:'module',imports:{'#keyframes':'./host/web/values-web.js','#host':'./host/web/web.js','#native-test':'./host/web/web.js','#values-backend':{lith:'./host/native/values-native.js',default:'./host/web/values-web.js'}}})+'\n');
import {readdirSync,mkdirSync,renameSync} from 'node:fs';
import {dirname,join} from 'node:path';
function declarations(from,to) {
  for(const item of readdirSync(from,{withFileTypes:true})) {
    if(item.name==='package.json')continue;
    const source=join(from,item.name),target=join(to,item.name);
    if(item.isDirectory()) declarations(source,target);
    else if(item.name.endsWith('.d.ts')) {mkdirSync(dirname(target),{recursive:true});renameSync(source,target);}
  }
}
declarations(new URL('dist/',import.meta.url).pathname, new URL('types/generated/',import.meta.url).pathname);
// Keep declaration imports inside the published type tree. In particular, a
// re-export from #host must not pull native implementation sources into Web TSX.
const { imports } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
const typeImports = Object.fromEntries(Object.entries(imports).map(([name, targets]) => [
  name, (targets.types ?? targets.default).replace(/^\.\/src\//, './').replace(/\.ts$/, '.d.ts'),
]));
writeFileSync(new URL('types/generated/package.json', import.meta.url),
  JSON.stringify({ type: 'module', imports: typeImports }) + '\n');
