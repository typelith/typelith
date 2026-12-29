import type { Navigation } from '../window/navigation.js';

export interface LinkActivationService { activate(href: string): void }

const SCHEME=/^[a-zA-Z][a-zA-Z0-9+.-]*:/;
let externalWarned=false;
/** An activated link's `href` — relative or same-origin: the app's `Navigation`; external: the system (not available
 *  natively before `lith:open_url`, G-HOST-005: the click was dispatched, a development warning says the rest). */
export function followLink(navigation:(()=>Navigation)|undefined,href:string|undefined):void{
  if(href===undefined||href==='')return;
  const current=navigation?.().currentEntry?.url??'';
  const origin=(url:string):string=>{const m=/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*)/.exec(url);return m?m[1]!.toLowerCase():'';};
  if(SCHEME.test(href)&&(origin(href)===''||origin(href)!==origin(current))){
    if(!externalWarned){externalWarned=true;console.error('lapis: <Link href="'+href+'">: opening external links needs the lith:open_url host capability (G-HOST-005); only click was dispatched');}
    return;
  }
  if(navigation)navigation().navigate(href);
}
