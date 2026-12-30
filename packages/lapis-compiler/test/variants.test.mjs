import test from 'node:test';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import lapis from '../dist/lapis-compiler/src/vite.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform,recipeManifest} from '../dist/lapis-compiler/src/transform.js';
import {createContext,nativeModule} from './support/native-module.mjs';
import {recipeContributions} from '../dist/lapis-compiler/src/recipes.js';
import {variants} from '../../lapis/dist/styling/variants.js';
import {classText} from '../../lapis/dist/styling/class.js';

const text=readFileSync(new URL('../../lapis/test/ui/button-recipe.ts',import.meta.url),'utf8');
test('canonical button fragments link with the Web and native style registries',async()=>{
  const ctx=createContext();
  const output=transform({file:'button.ts',text});
  assert.match(output.code,/recipeFromJSON/);
  ctx.add(output.collections);
  const dir=mkdtempSync(join(import.meta.dirname,'../../lapis/.d90-web-'));
  try {
    const path=join(dir,'button.mjs');
    writeFileSync(path,output.code);
    const {buttonVariants}=await import(pathToFileURL(path).href);
    assert.match(classText(buttonVariants()),/bg-primary .*shadow-xs h-10 px-4 text-sm rounded-lg$/);
    assert.match(classText(buttonVariants({variant:'ghost',size:'icon'})),/hover:text-accent-fg size-10 rounded-lg$/);
  } finally {rmSync(dir,{recursive:true,force:true});}
  assert.ok(ctx.literals.size===10);
  assert.match(nativeModule(ctx),/bg-primary/);
  const css=ctx.cssModule();
  for (const part of ['--color-primary','--lapis-ease:linear(','--lapis-shadow:var(--shadow-xs,0 1px 1px','transition-property:']) assert.ok(css.includes(part),part);
  for (const invalid of ['unknown-class','p-1 p-2'])
    assert.throws(()=>transform({file:'bad.ts',text:text.replace('shadow-xs',invalid)}),/unknown|conflict|unsupported|not supported/);
  assert.throws(()=>transform({file:'bad.ts',text:text.replace('size: "md"','size: "huge"')}),/invalid choice/);
});

import {resolveRecipe} from '../../lapis/dist/styling/recipe.js';
test('a child variant overrides only its named slots',()=>{
  const parent={slots:{root:'',thumb:''},variants:{size:{sm:{root:'p-1',thumb:'rounded-lg'}}}};
  const child=resolveRecipe({extends:'base',variants:{size:{sm:{root:'p-2'}}}},()=>parent);
  assert.deepEqual(child.variants.size.sm,{root:'p-2',thumb:'rounded-lg'});
});
test('slot fragments, defaults and compound variants compose in declaration order',()=>{
  const input={base:'flex',slots:{root:'p-1',thumb:'bg-primary'},
    variants:{size:{sm:{root:'p-2',thumb:'rounded-lg'}},tone:{danger:'bg-destructive'}},
    defaultVariants:{size:'sm'},compoundVariants:[{when:{size:'sm',tone:'danger'},class:{root:'p-3',thumb:'text-fg'}}]};
  assert.equal(classText(variants(input)({},[{variants:{size:undefined}}]).thumb),'flex bg-primary rounded-lg');
  const v=variants(input)({tone:'danger',classes:{root:'p-4',thumb:'rounded-md'},class:'p-5'});
  assert.deepEqual(Object.keys(v),['root','thumb']);
  assert.equal(classText(v.root),'flex p-1 p-2 bg-destructive p-3 p-4 p-5');
  assert.equal(classText(v.thumb),'flex bg-primary rounded-lg text-fg rounded-md');
  const ctx=createContext();
  const manifest=recipeManifest([input],ctx.reg);
  ctx.add(recipeContributions(manifest));
  assert.match(ctx.cssModule(),/--color-destructive/);
  assert.match(nativeModule(ctx),/bg-destructive/);
  assert.throws(()=>recipeContributions('{"version":2}'),/version/);
  assert.equal(classText(variants({base:'p-1'})({class:'p-2'})),'p-1 p-2');
});

test('boolean choices retain explicit false and compound order',()=>{
  const select=variants({variants:{on:{true:'bg-primary',false:'bg-secondary'}},defaultVariants:{on:true},
    compoundVariants:[{when:{on:false},class:'p-1'},{when:{on:false},class:'p-2'}]});
  assert.equal(classText(select()),'bg-primary');
  assert.equal(classText(select({on:false})),'bg-secondary p-1 p-2');
});

test('Vite links installed UI fragments without transforming node_modules',()=>{
  const dir=mkdtempSync(join(import.meta.dirname,'.d90-vite-'));
  try {
    const ui=join(dir,'node_modules/@lapisui/kit');
    mkdirSync(ui,{recursive:true});
    writeFileSync(join(ui,'recipes.json'),recipeManifest([{base:'bg-primary/80'}],createContext().reg));
    const plugin=lapis({include:[],theme:false});
    plugin.configResolved({root:dir,command:'build'});
    plugin.buildStart.call({});
    const css=plugin.load(plugin.resolveId('virtual:lapisui/styles.css'));
    assert.match(css,/color-mix\(in oklab, var\(--color-primary/);
    assert.match(plugin.load(plugin.resolveId('virtual:lapisui/styles')),/bg-primary\/80/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('S3 extends merges the parent statically, child keys win, and the manifest checks names and cycles',()=>{
  const popup={name:'Popup',base:'p-2',slots:{root:'bg-popover',arrow:'size-2'},variants:{size:{sm:'p-1',lg:'p-3'}},
    defaultVariants:{size:'sm'},compoundVariants:[{when:{size:'lg'},class:'shadow-md'}]};
  const menu={name:'Menu.Content',extends:'Popup',slots:{root:'bg-card'},variants:{size:{lg:'p-4'},tone:{dim:'opacity-50'}},
    defaultVariants:{size:'lg'},compoundVariants:[{when:{size:'lg'},class:'shadow-lg'}]};
  const manifest=JSON.parse(recipeManifest([popup,menu],createContext().reg));
  assert.equal(manifest.version,2);
  const resolved=manifest.recipes[1];
  assert.equal(resolved.extends,undefined);
  assert.deepEqual(resolved,{name:'Menu.Content',base:'p-2',slots:{root:'bg-card',arrow:'size-2'},
    variants:{size:{sm:'p-1',lg:'p-4'},tone:{dim:'opacity-50'}},defaultVariants:{size:'lg'},
    compoundVariants:[{when:{size:'lg'},class:'shadow-md'},{when:{size:'lg'},class:'shadow-lg'}]});
  assert.throws(()=>recipeManifest([popup,{...popup}],createContext().reg),/duplicate recipe name Popup/);
  assert.throws(()=>recipeManifest([{name:'A',extends:'B'},{name:'B',extends:'A'}],createContext().reg),/cyclic extends A -> B -> A/);
  assert.throws(()=>recipeManifest([{name:'A',extends:'Nope'}],createContext().reg),/extends unknown recipe Nope/);
  assert.throws(()=>variants({extends:'Popup'}),/resolved by the build/);
  // the Web transform resolves extends against the installed manifest's recipes
  const source=`import {variants} from '@lapisui/core';\nexport const menu=variants({"name":"Menu.Content","extends":"Popup","slots":{"root":"bg-card"}});`;
  const out=transform({file:'menu.ts',text:source,options:{recipes:()=>manifest.recipes}});
  assert.match(out.code,/bg-popover|size-2/);
  assert.match(out.code,/strict\W+true/);
  assert.match(transform({file:'menu.ts',text:source,options:{recipes:()=>manifest.recipes,release:true}}).code,/strict\W+false/);
  assert.throws(()=>transform({file:'menu.ts',text:source}),/extends unknown recipe Popup/);
});

test('S3 override layers apply after the compounds, outermost first, before classes and class',()=>{
  const v=variants({name:'Thing',base:'flex',slots:{root:'p-1',thumb:'bg-primary'},variants:{size:{sm:'p-2',lg:'p-3'}},
    defaultVariants:{size:'sm'},compoundVariants:[{when:{size:'sm'},class:{thumb:'rounded-lg'}}]});
  const layers=[
    {base:'gap-1',slots:{thumb:'bg-accent'},variants:{size:{sm:'p-4',lg:'p-5'}},compoundVariants:[{when:{size:'sm'},class:{thumb:'rounded-md'}}]},
    {slots:{root:['m-1','m-2']},variants:{size:{sm:{thumb:'text-fg'}}}},
  ];
  const out=v({classes:{root:'p-6'},class:'p-7'},layers);
  assert.equal(classText(out.root),'flex p-1 p-2 gap-1 p-4 m-1 m-2 p-6 p-7');
  assert.equal(classText(out.thumb),'flex bg-primary rounded-lg gap-1 bg-accent rounded-md text-fg');
  assert.equal(classText(v({size:'lg'},layers).root),'flex p-1 p-3 gap-1 p-5 m-1 m-2');
  assert.equal(classText(v({},[]).root),classText(v().root));
  for (const [bad,message] of [[{slots:{nope:'p-1'}},/override of Thing names unknown slot nope/],
    [{variants:{tone:{x:'p-1'}}},/unknown variant tone/],[{variants:{size:{xl:'p-1'}}},/unknown choice size=xl/],
    [{compoundVariants:[{when:{size:'xl'},class:'p-1'}]},/unknown compound condition size=xl/]])
    assert.throws(()=>v({},[bad]),message);
});

test('S3 a release plan ignores what an override names that the recipe does not have',async()=>{
  const text=`import {variants} from '@lapisui/core';\nexport const v=variants({"name":"Thing","base":"flex","variants":{"size":{"sm":"p-2"}},"defaultVariants":{"size":"sm"}});`;
  const dir=mkdtempSync(join(import.meta.dirname,'../../lapis/.s3-web-'));
  try {
    for (const release of [false,true]) {
      const path=join(dir,`v${release}.mjs`);
      writeFileSync(path,transform({file:'v.ts',text,options:{release}}).code);
      const {v}=await import(pathToFileURL(path).href);
      const bad=[{slots:{nope:'p-1'},variants:{size:{sm:'p-3',xl:'p-4'}}}];
      if (release) assert.equal(classText(v({},bad)),'flex p-2 p-3');
      else assert.throws(()=>v({},bad),/unknown slot nope/);
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
