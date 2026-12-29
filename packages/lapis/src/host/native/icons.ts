import { lucideData } from './icon-data.js';
/** Decode the same quantized Lucide paths used by the existing native host.
 * Format copied from tools/lapis/gen-ui-icons.mjs: p=M q=L r=C s=Z;
 * each coordinate is two base-64 digits with offset 1024, scale 64. */
export function iconPath(name:string):string {
  const key=name.startsWith('lucide:')?name.slice(7):name;
  const start=lucideData.indexOf('\n'+key+' ');
  if(start<0)throw new Error('Unknown Lucide icon: '+name);
  const offset=start+key.length+2;
  const data=lucideData.slice(offset,lucideData.indexOf('\n',offset));
  if(data.startsWith('='))return iconPath(data.slice(1));
  let path='';
  for(let i=0;i<data.length;) {
    const command=data[i];
    if(command==='p'||command==='q'||command==='r'||command==='s') {
      path+=(command==='p'?'M':command==='q'?'L':command==='r'?'C':'Z')+' ';i++;
    } else {path+=String(((data.charCodeAt(i)-48)*64+data.charCodeAt(i+1)-48-1024)/64)+' ';i+=2;}
  }
  return path.trim();
}
