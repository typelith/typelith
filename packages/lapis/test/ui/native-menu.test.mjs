// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeMenus } from '../../src/host/native/native-menu.ts';

const leaf = {kind:'item', title:'Delete', id:'文件.删除', checked:true, radio:true, tone:'destructive', shortcut:'Mod+D', icon:'trash'};
const group = {kind:'submenu', title:'More', items:[leaf]};
const items = [{kind:'item', title:'Copy', id:'copy', enabled:false}, {kind:'separator'}, group];

test('row handles, Unicode ids, rect and point, independent replies and disposal', async () => {
  const host = new NativeMenus();
  const first = host.open(items, {x:2, y:4, width:9, height:8}, (rows, strings, x, y) => {
    assert.deepEqual(rows, [-1,4,-1,1,-1,2,2,120]);
    assert.deepEqual(strings, ['Copy','','','','','','More','','','Delete','Mod+D','trash']);
    assert.deepEqual([x,y], [6.5,8]);
    return 7;
  });
  const second = host.open([leaf], {x:3,y:5}, (_r,_s,x,y) => { assert.deepEqual([x,y],[3,5]); return 8; });
  host.complete(8,0);
  host.complete(8,1);
  host.complete(7,4);
  assert.deepEqual(await Promise.all([first,second]), [leaf.id,null]);
  for (const row of [1,2,3,5]) {
    const p = host.open(items,{x:0,y:0},()=>9);
    host.complete(9,row);
    assert.equal(await p,null);
  }
  const last = host.open(items,{x:0,y:0},()=>10);
  host.dispose();
  assert.equal(await last,null);
});

test('invalid input resolves to null and host refusal returns undefined immediately', async () => {
  const host = new NativeMenus();
  for (const list of [[],[leaf,leaf],[{...group,items:[group]}],[{kind:'separator'}],
      Array.from({length:129},(_,i)=>({...leaf,id:String(i)}))]) {
    assert.equal(await host.open(list,{x:0,y:0},()=>assert.fail()),null);
  }
  assert.equal(await host.open(items,{x:NaN,y:0},()=>assert.fail()),null);
  assert.equal(host.open(items,{x:0,y:0},()=>0),undefined);
});

test('persistent menu selection, replacement, stale events and cleanup', async () => {
  const menus = new NativeMenus(), calls = [], chosen = [];
  function publish(rows, strings) { calls.push([rows, strings]); return calls.length; }
  const first = menus.setBar([{...group, role:'file'}], id => chosen.push(id), publish);
  assert.deepEqual(calls[0][0], [-1,258,0,120]);
  const popup = menus.open([leaf], {x:0,y:0}, () => 42);
  menus.complete(1,2);
  menus.complete(42,1);
  menus.complete(1,2);
  assert.equal(await popup,leaf.id);
  const next = menus.setBar(items, id => chosen.push('new:'+id), publish);
  first();
  menus.complete(1,2);
  menus.complete(2,1);
  menus.complete(2,4);
  assert.deepEqual(chosen,[leaf.id,leaf.id,'new:'+leaf.id]);
  next(); next();
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2],[[],[]]);
  menus.setBar(items, () => assert.fail(), publish);
  menus.dispose();
  menus.complete(4,4);
  assert.equal(calls.length,5);
});
