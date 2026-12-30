import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { View, a11y } from '@lapisui/core';
import { Button } from '@lapisui/primitives';
import { signal } from '@lapisui/core/signals';
import { renderTest } from '@lapisui/core/testing';
import lapis from '@lapisui/compiler/vite';
import { project } from './consumer.mjs';
import { parseTheme } from '@lapisui/compiler/theme';
import { StyleRegistry } from '@lapisui/compiler/style';
import * as U from '@lapisui/kit';
import theme from '@lapisui/kit/theme';
import { compileRecipe } from '../../lapis/dist/styling/recipe.js';

test('main graph excludes the optional entries and each is importable', async () => {
  execFileSync(process.execPath,[import.meta.dirname+'/main-graph.mjs'],{stdio:'inherit'});
  assert.equal(typeof (await import('@lapisui/kit/carousel')).Carousel,'function');
  assert.equal(typeof (await import('@lapisui/kit/mask')).MaskedInput,'function');
  assert.equal(typeof (await import('@lapisui/kit/qr')).QrCode,'function');
});

test('preset extends statically and every precompiled fragment links into Web and native tables', () => {
  const preset = readFileSync(new URL('../theme.ts',import.meta.url),'utf8');
  const parsed = parseTheme('export default {extends:["@lapisui/kit/theme"]}',{
    root:'/consumer',readText:path=>path==='/consumer/node_modules/@lapisui/kit/theme.ts'?preset:undefined,
  });
  assert.equal(parsed.colors.size,74);
  assert.equal(parsed.springs.size,4);
  assert.deepEqual([...parsed.colors.keys()],Object.keys(theme.colors));
  const manifest = JSON.parse(readFileSync(new URL('../recipes.json',import.meta.url)));
  assert.equal(manifest.version,2);
  assert.equal(new Set(manifest.recipes.map(r=>r.name)).size,manifest.recipes.length);
  const plugin=lapis({include:[]});
  plugin.configResolved({root:project,command:'build'});
  plugin.buildStart.call({});
  const css=plugin.load(plugin.resolveId('virtual:lapisui/styles.css'));
  const table=plugin.load(plugin.resolveId('virtual:lapisui/styles'));
  assert.match(css,/--color-primary/);
  for(const recipe of manifest.recipes) for(const fragment of compileRecipe(recipe).fragments)
    for(const token of fragment.split(/\s+/)) assert.ok(table.includes(JSON.stringify(token)),token);
});

test('IconButton keeps its accessible name live',()=>{
  const label=signal('Save');let mounts=0;
  const t=renderTest(()=>U.IconButton({use:()=>{mounts++;},get label(){return label.value;}}),{accessibility:true});
  const button=t.getByRole('button',{name:'Save'});
  label.value='Done';
  assert.equal(button.element.attributes.get('aria-label'),'Done');
  assert.equal(mounts,1,'changing the label must not remount other attachments');
  t.dispose();
});

test('reactive choices, controlled checks, per-slot overrides and keyboard semantics', () => {
  const variant=signal('outline'), checked=signal(false);
  const t=renderTest(()=>[
    U.Button({children:'Save',get variant(){return variant.value;},class:'px-6'}),
    U.Switch({use:[a11y({label:'Sync'})],get checked(){return checked.value;},onCheckedChange:v=>{checked.value=v;},classes:{root:'px-1',thumb:'bg-accent'},class:'px-2'}),
  ],{accessibility:true});
  try {
    const button=t.getByRole('button'), toggle=t.getByRole('switch');
    const classes=n=>n.element.attributes.get('class');
    assert.match(classes(button),/border-border.*px-6$/);
    variant.value='destructive';
    assert.match(classes(button),/bg-destructive.*px-6$/);
    assert.match(classes(toggle),/px-1 px-2$/);
    const [thumb]=t.findAll(View).filter(v=>!v.element.attributes.has('role'));assert.match(classes(thumb),/bg-accent$/);
    assert.equal(toggle.perform('click'),true);
    assert.equal(checked.value,true);
    assert.equal(toggle.a11y.states.checked,true);
    checked.value=false;
    assert.equal(toggle.a11y.states.checked,false);
  } finally {t.dispose();}
});

test('confirm and alert keep the default skin, override only this call and restore focus', async () => {
  let result;
  const t=renderTest(()=>[
    Button({children:'Ask',onClick:()=>{result=U.confirm('Proceed?',{classes:{ok:'px-6'}});}}),
    Button({children:'Tell',onClick:()=>{result=U.alert('Done');}}),
  ]);
  try {
    const ask=t.getByRole('button',{name:'Ask'});
    ask.focus();ask.click();
    assert.match(t.getByRole('alertdialog').element.attributes.get('class'),/bg-popover/);
    const ok=t.getByRole('button',{name:'OK'});
    assert.match(ok.element.attributes.get('class'),/bg-primary.*px-6$/);
    assert.equal(t.getByRole('button',{name:'Cancel'}).a11y.states.focused,true);
    ok.click();assert.equal(await result,true);await t.settle();
    assert.equal(ask.a11y.states.focused,true);
    t.getByRole('button',{name:'Tell'}).click();
    const next=t.getByRole('button',{name:'OK'});
    assert.match(next.element.attributes.get('class'),/bg-primary/);
    assert.doesNotMatch(next.element.attributes.get('class'),/px-6/);
    next.click();assert.equal(await result,undefined);
  } finally {t.dispose();}
});

test('tabs follow keyboard selection and preserve the user attachment', () => {
  let attached=false;
  const t=renderTest(()=>U.Tabs({defaultValue:'a',children:U.Tabs.List({children:[
    U.Tabs.Trigger({value:'a',children:'First',use:()=>{attached=true;}}),
    U.Tabs.Trigger({value:'b',children:'Second'}),
  ]})}));
  try {
    assert.equal(attached,true);
    const first=t.getByRole('tab',{name:'First'});
    first.focus(); first.key('ArrowRight');
    assert.equal(t.getByRole('tab',{name:'Second'}).a11y.states.selected,true);
  } finally {t.dispose();}
});

test('published component parts retain their prop declarations', () => {
  for (const module of ['controls','overlays','display','tabs']) {
    const declarations=readFileSync(new URL('../dist/src/'+module+'.d.ts',import.meta.url),'utf8');
    assert.doesNotMatch(declarations,/\bvar \w+(: any)?;/);
  }
});

test('the preset exposes every semantic utility on all build targets', () => {
  const text = readFileSync(new URL('../theme.ts',import.meta.url),'utf8');
  for (const [platform, height] of Object.entries({macos:28,windows:32,linux:32,ios:44,android:48,web:36})) {
    const preset = parseTheme('export default {extends:["@lapisui/kit/theme"]}', {
      platform, root:'/consumer', readText:path => path==='/consumer/node_modules/@lapisui/kit/theme.ts' ? text : undefined,
    });
    const reg = new StyleRegistry(preset);
    for (const [prefix, section] of [['rounded',preset.radius], ['h',preset.spacing], ['text',preset.fontSize]]) {
      for (const key of section.keys()) reg.checkLiteral(prefix + '-' + key);
    }
    assert.equal(preset.radius.size,14);
    assert.equal(preset.spacing.size,29);
    assert.equal(preset.fontSize.size,11);
    assert.equal(reg.resolve('h-control-md')[0].props.h,height);
    assert.equal(reg.resolve('text-input')[0].props.fontSize,16);
    assert.equal(reg.resolve('size-control-md')[0].props.w,height);
    assert.equal(reg.resolve('px-pad-md')[0].props.padL,12);
    assert.deepEqual([...preset.colors.keys()],Object.keys(theme.colors));
  }
});

const recipes = JSON.parse(readFileSync(new URL('../recipes.json',import.meta.url))).recipes;
const recipe = name => recipes.find(r => r.name === name);
/** The preset as a build for `platform` reads it. */
const presetOf = platform => new StyleRegistry(parseTheme('export default {extends:["@lapisui/kit/theme"]}', {
  platform, root:'/consumer', readText:path => path==='/consumer/node_modules/@lapisui/kit/theme.ts' ? readFileSync(new URL('../theme.ts',import.meta.url),'utf8') : undefined,
}));

test('what is pressed is high enough for a finger on a phone, and stays compact on a desktop', () => {
  const {base,variants:{size}} = recipe('Button'), {slots} = recipe('Parts'), toast = recipe('Toast').slots;
  const pressed = {
    button:base+' '+size.md, icon:base+' '+size.icon, input:recipe('Input').base+' '+recipe('Input').variants.multiline.false, slider:recipe('Slider').slots.root,
    trigger:slots.trigger, item:slots.item, option:slots.option, radio:slots.radio, tab:slots.tab, header:slots.header, action:toast.action, close:toast.close,
  };
  const heights = platform => {
    const reg = presetOf(platform);
    return Object.fromEntries(Object.entries(pressed).map(([name,classes]) => {
      return [name,Math.max(...classes.split(' ').filter(c => !c.includes(':')).flatMap(c => reg.resolve(c) ?? []).map(r => r.props).flatMap(p => [p.h ?? 0,p.minH ?? 0,p.touchMin ?? 0]))];
    }));
  };
  for (const [name,height] of Object.entries(heights('ios'))) assert.ok(height >= 44, 'ios: '+name+' '+height);
  for (const [name,height] of Object.entries(heights('android'))) assert.ok(height >= 48, 'android: '+name+' '+height);
  assert.deepEqual(heights('linux'),{button:32,icon:32,input:32,slider:24,trigger:32,item:32,option:32,radio:32,tab:32,header:32,action:32,close:24});
});

test('the border of a control stands out from what is behind it, and a placeholder is no value but can be read', () => {
  const light = hex => { const [r,g,b] = [1,3,5].map(i => { const c = parseInt(hex.slice(i,i+2),16)/255; return c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4; }); return .2126*r+.7152*g+.0722*b; };
  const contrast = (a,b) => { const [x,y] = [light(a),light(b)].sort((p,q) => q-p); return (x+.05)/(y+.05); };
  for (const scheme of ['light','dark']) for (const behind of ['bg','surface','card','popover']) {
    const color = name => theme.colors[name][scheme], over = color(behind);
    assert.ok(contrast(color('input'),over) >= 3, scheme+' input on '+behind);
    assert.ok(contrast(color('muted-fg'),over) >= 4.5, scheme+' placeholder on '+behind);
  }
  assert.match(recipe('Input').base,/\bplaceholder:text-muted-fg\b/);
});

test('Combobox.Option without children shows the current option beside its tick', () => {
  const options = signal(['甲']), selected = [];
  const t = renderTest(() => U.Combobox({ get options() { return options.value; }, onValueChange: value => selected.push(value), children: [
    U.Combobox.Input({ id: 'input' }), U.Combobox.Popup({ children: U.Combobox.Option({ index: 0, id: 'x' }) }),
  ] }), { accessibility: true });
  t.find('input').click();
  assert.ok(t.getByRole('option', { name: '甲' }));
  options.value = ['乙'];
  const option = t.getByRole('option', { name: '乙' });
  assert.equal(option.text, '乙');
  option.click();
  assert.deepEqual(selected, ['乙']);
  t.dispose();
});

test('U.Tabs shares primitive selection state without wrapper drift', () => {
  const { useTabsValue } = Button ? { useTabsValue: null } : {};
  void useTabsValue;
  const seen = [];
  const t = renderTest(() => U.Tabs({
    defaultValue: 'one',
    onValueChange: v => seen.push(v),
    children: [
      U.Tabs.List({
        children: [
          U.Tabs.Trigger({ id: 'tab-one', value: 'one', children: 'One' }),
          U.Tabs.Trigger({ id: 'tab-two', value: 'two', children: 'Two' }),
        ],
      }),
      U.Tabs.Content({ id: 'panel-one', value: 'one', children: 'First' }),
      U.Tabs.Content({ id: 'panel-two', value: 'two', children: 'Second' }),
    ],
  }));
  assert.equal(t.findAll(View, { id: 'panel-one' }).length, 1);
  assert.equal(t.findAll(View, { id: 'panel-two' }).length, 0);
  t.find('view', { id: 'tab-two' }).click();
  assert.deepEqual(seen, ['two']);
  assert.equal(t.findAll(View, { id: 'panel-one' }).length, 0);
  assert.equal(t.findAll(View, { id: 'panel-two' }).length, 1);
  t.dispose();
});
