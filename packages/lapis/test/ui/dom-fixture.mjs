// Deliberately small DOM API shim, not a layout engine or browser substitute.
export class Node {
 constructor(doc,tag,text=''){this.ownerDocument=doc;this.tag=tag;this.text=text;this.parentNode=null;this.childNodes=[];this.attributes=new Map();this.listeners=new Map();this.className='';this.value='';this.style={overflow:''};this.captures=new Set();this.scrollTop=0;this.scrollLeft=0;}
 get textContent(){return this.text+this.childNodes.map(n=>n.textContent).join('');}
 set textContent(text){this.text=text;this.childNodes=[];}
 get nextSibling(){return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this)+1]??null;}
 get isConnected(){return this===this.ownerDocument.body||!!this.parentNode?.isConnected;}
 insertBefore(child,before){child.parentNode?.removeChild(child);const i=before===null?this.childNodes.length:this.childNodes.indexOf(before);if(i<0)throw Error('not a child');this.childNodes.splice(i,0,child);child.parentNode=this;}
 removeChild(child){const i=this.childNodes.indexOf(child);if(i<0)throw Error('not a child');this.childNodes.splice(i,1);child.parentNode=null;}
 setAttribute(name,value){this.attributes.set(name,value);}
 removeAttribute(name){this.attributes.delete(name);}
 hasAttribute(name){return this.attributes.has(name);}
 getAttribute(name){return this.attributes.has(name)?String(this.attributes.get(name)):null;}
 get localName(){return this.tag;}
 contains(node){for(;node;node=node.parentNode)if(node===this)return true;return false;}
 get nodeType(){return this.tag==='#text'?3:1;}
 addEventListener(kind,handler,options){if(!this.listeners.has(kind))this.listeners.set(kind,[]);this.listeners.get(kind).push({handler,options});}
 removeEventListener(kind,handler){this.listeners.set(kind,this.listeners.get(kind).filter(x=>x.handler!==handler));}
 focus(){if(this.ownerDocument.activeElement===this)return;const previous=this.ownerDocument.activeElement;this.ownerDocument.activeElement=this;previous?.fire('blur');this.fire('focus');}
 blur(){if(this.ownerDocument.activeElement===this){this.ownerDocument.activeElement=null;this.fire('blur');}}
 getBoundingClientRect(){return {x:1,y:2,width:3,height:4,top:2,left:1,right:4,bottom:6,toJSON(){return this;}};}
 scrollTo(x,y){this.scrollTop=typeof x==='number'?y:x.top??this.scrollTop;this.scrollLeft=typeof x==='number'?x:x.left??this.scrollLeft;this.fire('scroll');}
 scrollIntoView(){}
 setPointerCapture(id){this.captures.add(id);}
 releasePointerCapture(id){this.captures.delete(id);}
 hasPointerCapture(id){return this.captures.has(id);}
 fire(type,event=new Event(type,{bubbles:true,cancelable:true})){
  Object.defineProperty(event,'target',{configurable:true,value:this});
  const ancestors=[];for(let n=this;n;n=n.parentNode)ancestors.push(n);
  for(const n of ancestors.reverse())for(const entry of n.listeners.get(type)??[])entry.handler(event);
  return event;
 }
}
export class Document {
 constructor(){this.body=new Node(this,'body');this.activeElement=null;this.defaultView={requestAnimationFrame:fn=>{fn(123);return 1;}};}
 createElement(tag){return new Node(this,tag);}
 createElementNS(ns,tag){const node=this.createElement(tag);node.namespaceURI=ns;return node;}
 createTextNode(text){return new Node(this,'#text',text);}
}
// Browser Navigation API shim (same-origin only): absolute URLs, `auto` → push/replace, cross-document loads unless intercepted.
class HistoryEntry {
 constructor(url,key,id,index,state,sameDocument){Object.assign(this,{url,key,id,index,sameDocument});this.state=state;}
 getState(){return structuredClone(this.state);}
}
export class Navigation {
 constructor(url='https://app.test/'){this.n=0;this.list=[this.make(url,undefined,undefined,false)];this.index=0;this.listeners=new Map();this.loads=[];}
 make(url,state,key,same){const n=++this.n;return new HistoryEntry(url,key??'key'+n,'id'+n,0,structuredClone(state),same);}
 get currentEntry(){return this.list[this.index];}
 get canGoBack(){return this.index>0;}
 get canGoForward(){return this.index<this.list.length-1;}
 entries(){return this.list.slice();}
 addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn);}
 removeEventListener(type,fn){this.listeners.get(type)?.delete(fn);}
 emit(type,event){for(const fn of [...this.listeners.get(type)??[]])fn(event);}
 navigate(url,{state,info,history='auto'}={}){
  const href=new URL(url,this.currentEntry.url).href;
  const type=history==='replace'||(history==='auto'&&href===this.currentEntry.url)?'replace':'push';
  return this.run(type,{url:href,key:null,id:null,index:-1,sameDocument:false,getState:()=>state},info,()=>{
   const current=this.currentEntry;
   if(type==='replace'){const next=this.make(href,state,current.key,true);next.index=this.index;this.list[this.index]=next;return next;}
   this.list.splice(this.index+1);const next=this.make(href,state,undefined,true);next.index=this.list.length;this.list.push(next);this.index=next.index;return next;
  });
 }
 traverseTo(key,{info}={}){
  const target=this.list.find(e=>e.key===key);
  if(!target){const e=new DOMException('No entry','InvalidStateError');return {committed:Promise.reject(e),finished:Promise.reject(e)};}
  return this.run('traverse',{url:target.url,key:target.key,id:target.id,index:target.index,sameDocument:target.sameDocument,getState:()=>target.getState()},info,()=>{this.index=target.index;return target;},target.sameDocument);
 }
 back(o){return this.traverseTo(this.list[this.index-1]?.key??'',o);}
 forward(o){return this.traverseTo(this.list[this.index+1]?.key??'',o);}
 run(type,destination,info,commit,sameDocument=false){
  const controller=new AbortController(),handlers=[];let intercepted=false;
  const event=new Event('navigate',{cancelable:true});
  Object.assign(event,{navigationType:type,destination,canIntercept:true,signal:controller.signal,info,intercept(o){intercepted=true;if(o?.handler)handlers.push(o.handler);}});
  this.emit('navigate',event);
  if(event.defaultPrevented){const e=new DOMException('Canceled','AbortError');this.emit('navigateerror',{type:'navigateerror',error:e});const p=Promise.reject(e);p.catch(()=>{});return {committed:p,finished:p};}
  if(!intercepted&&!sameDocument){this.loads.push(destination.url);return {committed:new Promise(()=>{}),finished:new Promise(()=>{})};}
  const from=this.currentEntry,entry=commit();
  this.emit('currententrychange',{type:'currententrychange',navigationType:type,from});
  const finished=Promise.all(handlers.map(h=>h())).then(()=>{this.emit('navigatesuccess',{type:'navigatesuccess'});return entry;});
  return {committed:Promise.resolve(entry),finished};
 }
}
