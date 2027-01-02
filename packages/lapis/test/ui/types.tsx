import { View, Text, Input } from '@lapisui/core';
import type { PointerEvent, InputElement, Element, Navigation, Event } from '@lapisui/core';
import {signal} from '@lapisui/core/signals';
import {Dialog,Menu,Tabs,Checkbox,tooltip,toast,Toaster} from '@lapisui/primitives';
// @lapisui/primitives: compound statics in JSX, controlled props, attachments
const checked=signal<boolean|'indeterminate'>(false);
const components=<View>
  <Dialog onOpenChange={open=>{const b:boolean=open;void b;}}>
    <Dialog.Trigger class="btn" render={props=><View {...props}/>}>Open</Dialog.Trigger>
    <Dialog.Portal><Dialog.Backdrop class="fixed inset-0"/>
    <Dialog.Popup initialFocus={()=>null} onEscapeKeyDown={e=>e.preventDefault()}><Dialog.Title>T</Dialog.Title><Dialog.Close>x</Dialog.Close></Dialog.Popup></Dialog.Portal>
  </Dialog>
  <Menu><Menu.Trigger>m</Menu.Trigger><Menu.Content placement="bottom-end"><Menu.Item onSelect={e=>e.preventDefault()}>a</Menu.Item></Menu.Content></Menu>
  <Tabs defaultValue="a"><Tabs.List><Tabs.Trigger value="a">A</Tabs.Trigger></Tabs.List><Tabs.Content value="a" keepMounted>a</Tabs.Content></Tabs>
  <Checkbox checked={checked.value} onCheckedChange={v=>{checked.value=v;}}><Checkbox.Indicator/></Checkbox>
  <Text use={tooltip('hint',{placement:'top'})}>t</Text>
  <Toaster position="bottom-right" max={2}/>
</View>;
void components;void toast('saved',{duration:1000}).dismiss;
// @ts-expect-error placement is one of the 12 sides / alignments
const badPlacement=<Menu.Content placement="middle"/>;void badPlacement;
import {ref,For,Show,createContext} from '@lapisui/core';
import type {Child,ClassValue,InputProps,ViewProps} from '@lapisui/core';
const input=ref<InputElement>();
const props:InputProps={ref:input,onInput:e=>{const value:string=e.currentTarget.value;void value;}};
const context=createContext('x');
const valid=<context.Provider value="y"><Show when={true}><Input {...props}/></Show><For each={['x']}>{(item,index)=><Text>{item}{index.value}</Text>}</For></context.Provider>;
void valid;
// @ts-expect-error Signals are not children
const bad:Child=signal(1);
// @ts-expect-error unknown shared HTML tag
const div=<div/>;
// @ts-expect-error className is not class
const className:ViewProps={className:'x'};
const on=signal(false);
const classes=<View class={['px-4 py-2',on.value&&'bg-blue-600',on.value?'text-sm':'text-base',[null,undefined,['m-1']]]}/>;
const classValue:ClassValue=['p-2',false];
void classes;void classValue;
// @ts-expect-error class has no object form
const classObject=<View class={{'p-2':true}}/>;
// @ts-expect-error class parts are strings
const classNumber=<View class={['p-2',1]}/>;
const style=<View style={{display:'none',width:20,opacity:0.5}}/>;
// @ts-expect-error unknown style property
const badStyle=<View style={{notAProperty:1}}/>;
// @ts-expect-error unsupported display value
const badDisplay=<View style={{display:'grid'}}/>;
// @ts-expect-error global document is not in shared DOM subset
void document;
// @ts-expect-error shared PointerEvent is an interface, not a constructor
void new PointerEvent('pointerdown');
// @ts-expect-error browser-only members are not shared
input.value?.innerHTML;
// @ts-expect-error Context value is readonly
context.value='x';
import {onMount} from '@lapisui/core';

import {Await,Suspense,Theme,Window,render} from '@lapisui/core';
import type {WindowStateKind,TitleBarArea,CloseRequest} from '@lapisui/core';
import {ResizeObserver} from '@lapisui/core';
const asyncUI=<Suspense fallback={<Text>loading</Text>}><Await of={Promise.resolve('ok')} catch={error=><Text>{String(error)}</Text>}>{(value,pending)=><Text>{value.value.toUpperCase()}{pending.value}</Text>}</Await></Suspense>;
const theme=<Theme.Provider value={{colors:{'brand-500':'red'}}}><View style={{width:Window.innerWidth/2,height:Window.innerHeight}}/></Theme.Provider>;
// @ts-expect-error unknown theme token
Theme.color('misspelled');
// @ts-expect-error the color scheme is set only at the root (Theme.setColorScheme), not per subtree
const localScheme=<Theme.Provider value={{colorScheme:'dark'}}>{null}</Theme.Provider>;
// @ts-expect-error breakpoint overrides are static only
const badTheme=<Theme.Provider value={{screens:{md:500}}}>{null}</Theme.Provider>;
// @ts-expect-error Window constructor is private; use Window.open()
new Window();
// @ts-expect-error Window.current is a getter, not a method
Window.current();
// @ts-expect-error render requires a mount target element
render(()=><View/>);
function checkWindowApi(target:Element):void{
  const mounted=render(()=><View/>,target,{url:'/embed'});void mounted;
  const w:Window=Window.open(win=><Text>{win.title}{win.state}</Text>,{title:'Hi',width:640,height:480,url:'/',customTitleBar:false});
  const w2:Window=Window.open({url:'/popup'});void w2;
  const main:Window|null=Window.main,cur:Window=Window.current,all:readonly Window[]=Window.all,can:boolean=Window.canOpen;
  const st:WindowStateKind=w.state,area:TitleBarArea=w.titleBarArea,act:boolean=w.active,u:URL=w.url;
  w.title='Next';
  const off:()=>void=w.onClose((e:CloseRequest)=>{if(!e.defaultPrevented)e.preventDefault();});
  void main;void cur;void all;void can;void st;void area;void act;void u;void off;
  void w.opened;void w.closed;void w.setState('maximized');void w.resize(800,600);void w.activate();void w.protectFromCapture(true);void w.beginMove();void w.showMenu();w.close();
}
void checkWindowApi;
const safe:number=Window.safeArea.top+Window.keyboard.height+Window.devicePixelRatio;void safe;
const scheme:'light'|'dark'=Window.systemColorScheme;void scheme;
const coarse:boolean=Window.pointer.coarse;void coarse;
// @ts-expect-error Window.colorScheme is Window.systemColorScheme (the app's scheme is Theme.colorScheme)
void Window.colorScheme;
const layer:Element=Window.topLayer;void layer;
const nav:Navigation=Window.navigation;void nav.currentEntry?.key;
// @ts-expect-error window members are read-only
Window.innerWidth=3;
// @ts-expect-error static-only class
new Theme();
const resize=new ResizeObserver(entries=>{const width:number=entries[0]!.contentRect.width;void width;});
resize.disconnect();void asyncUI;void theme;

import {VirtualList, RecycleList} from '@lapisui/core';
import type {VirtualListProps, RecycleListProps, VirtualListElement} from '@lapisui/core';
import {tracked} from '@lapisui/core/signals';
const listRef = ref<VirtualListElement>();
const items = tracked.Array([{id:1,kind:'message'}]);
const lists = <View><VirtualList each={items} by={x=>x.id} size={(item,index)=>item.id+index+20} ref={listRef} columns={width=>width>500?2:1} anchor="end" group={x=>x.kind} header={key=><Text>{String(key)}</Text>} stickyHeaders horizontal overscan={40} endThreshold={80} onStartReached={()=>{}} onEndReached={()=>{}}>{(item,index)=><Text>{item.id}{index.value}</Text>}</VirtualList><RecycleList each={items} estimateSize={20} itemType={x=>x.kind}>{(item,index)=><Text>{item.value.id}{index.value}</Text>}</RecycleList></View>;
listRef.value?.scrollToIndex(2,{align:'nearest'});
listRef.value?.scrollToKey(1,{align:'center'});
const top: number|undefined = listRef.value?.scrollTop;
// @ts-expect-error exactly one sizing strategy
const twoSizes: VirtualListProps<number> = {each:[1],size:2,estimateSize:3,children:()=>null};
// @ts-expect-error sizing is required
const missingSize: VirtualListProps<number> = {each:[1],children:()=>null};
// @ts-expect-error item is a readonly signal
const badRecycle: RecycleListProps<number> = {each:[1],size:2,children:item=>{item.value=2;return null;}};
// @ts-expect-error unsupported alignment
listRef.value?.scrollToIndex(1,{align:'middle'});
void lists; void top;

import {Portal,portal} from '@lapisui/core';
import type {PortalHandle} from '@lapisui/core';
const layered=<Portal modal><Text>auto</Text></Portal>;
const topmost=<Portal target={Window.topLayer} modal><Text>top</Text></Portal>;
// @ts-expect-error the old mount prop is gone
const oldPortal=<Portal mount={Window.root}><Text>x</Text></Portal>;
const handle:PortalHandle=portal(()=><Text>toast</Text>,{target:Window.topLayer});
async function closeLater(){await using closing=portal(()=><Text>bye</Text>);void closing;handle[Symbol.dispose]();}
const listened=(el:Element)=>{const fn=(e:Event)=>void e.type;el.addEventListener('pointerdown',fn);el.removeEventListener('pointerdown',fn);return el.contains(Window.root);};
void layered;void topmost;void oldPortal;void closeLater;void listened;

import {NavigationStack,Single,ListDetail} from '@lapisui/core';
import type {Scene,NavigationEntries} from '@lapisui/core';
type Route={kind:'list'}|{kind:'mail';id:string};
function Routes(){
  const stack:NavigationEntries<Route>=NavigationStack.entries<Route>({initial:[{kind:'list'}],url:{encode:es=>'/'+es.length,decode:()=>[{kind:'list'}]}});
  const first:Route|undefined=stack.at(0);const count:number=stack.length;void first;void count;
  stack.push({kind:'mail',id:'1'});stack.replace({kind:'list'});stack.reset([{kind:'list'}]);stack.back();
  // @ts-expect-error entries are typed
  stack.push({kind:'other'});
  const Mail:Scene<Route>=p=><ListDetail {...p} isDetail={e=>e.kind==='mail'}/>;
  const local=tracked.Array<Route>([{kind:'list'}]);
  return <View>
    <NavigationStack entries={stack} scene={Window.innerWidth>=840?Mail:Single}>{e=><Text>{e.kind}</Text>}</NavigationStack>
    <NavigationStack entries={local} scene={NavigationStack.Sheet} by={e=>e.kind}>{e=><Text>{e.kind}</Text>}</NavigationStack>
    <NavigationStack entries={[1,2]} scene={NavigationStack.Single}>{n=><Text>{n.toFixed(0)}</Text>}</NavigationStack>
  </View>;
}
const nav2:Navigation=Window.navigation;nav2.addEventListener('navigate',e=>{if(e.canIntercept)e.intercept({handler:async()=>{}});});void nav2.back().finished;void Routes;

import {buttonVariants} from './button-recipe.js';
import {variants} from '@lapisui/core';
const buttonStyle = buttonVariants({variant:'ghost',size:'sm',class:'p-1'});
// @ts-expect-error undeclared size
buttonVariants({size:'tiny'});
const switchStyle = variants({slots:{root:'flex',thumb:'rounded-full'},variants:{size:{lg:{root:'h-8'}}}});
switchStyle({size:'lg',classes:{thumb:'p-1'}}).thumb;
// @ts-expect-error undeclared slot
switchStyle({classes:{missing:'p-1'}});
// @ts-expect-error invalid default
variants({variants:{size:{sm:'p-1'}},defaultVariants:{size:'lg'}});

const toggled = variants({variants:{on:{true:'bg-primary',false:'bg-secondary'}},defaultVariants:{on:false}});
toggled({on:true});
// @ts-expect-error not a boolean axis
buttonVariants({variant:true});
// Handlers see their own element as currentTarget; one standalone handler serves Input and TextArea without casts
import {TextArea, Scroll} from '@lapisui/core';
import type {InputEvent, KeyboardEvent as KeyEvent, ScrollElement} from '@lapisui/core';
function onFieldInput(e: InputEvent<InputElement>): void { const v: string = e.currentTarget.value; void v; }
const fields=<View><Input onInput={onFieldInput}/><TextArea onInput={onFieldInput}/><Scroll onScroll={(e: Event<ScrollElement>)=>{const top:number=e.currentTarget.scrollTop;void top;}}/></View>;
const keys=<View onKeyDown={(e: KeyEvent<Element>)=>e.currentTarget.focus()}/>;
// @ts-expect-error a View's currentTarget is not an input
const wrongTarget=<View onClick={e=>e.currentTarget.value}/>;
// @ts-expect-error a raw (host) event's currentTarget may be null
const rawTarget=(e: Event)=>e.currentTarget.focus();
void fields; void keys; void wrongTarget; void rawTarget;
// Defaults: a bare InputEvent is InputEvent<InputElement>, a bare PointerEvent is PointerEvent<Element>
function onPlainInput(e: InputEvent): void { const v: string = e.currentTarget.value; void v; }
const plainFields=<View><Input onInput={onPlainInput}/><TextArea onInput={onPlainInput}/></View>;
const plainPointer=<View onPointerDown={(e: PointerEvent)=>e.currentTarget.setPointerCapture(e.pointerId)}/>;
void plainFields; void plainPointer;
