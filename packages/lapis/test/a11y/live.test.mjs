// @lith-internals
// Accessibility A0: aria-live text and coalescing on the testing host's virtual clock.
import test from 'node:test';import assert from 'node:assert/strict';
import { View, Text, Show, For, a11y } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import {renderTest} from '../../dist/testing.js';
import {expression} from '../../dist/runtime/runtime.js';
import {signal} from '../../dist/signals/index.js';
import {POLITE_QUIET_MS,POLITE_MAX_MS} from '../../dist/a11y/live.js';

const polite=text=>({text,politeness:'polite'}),assertive=text=>({text,politeness:'assertive'});

test('polite: one slot per region, 120 ms of quiet, a counter clicked ten times announces only the last value',()=>{
 const count=signal(0);
 const t=renderTest(()=>[Button({onClick:()=>count.value++,children:'+1'}),View({use:[a11y({role:'status'})],children:['Saved ',expression(()=>count.value),' times']})],{accessibility:true});
 assert.equal(POLITE_QUIET_MS,120);
 const add=t.getByRole('button');
 for(let i=0;i<10;i++){add.click();t.advance(50);}
 assert.deepEqual(t.announcements(),[]);
 t.advance(69);assert.deepEqual(t.announcements(),[]);
 t.advance(1);assert.deepEqual(t.announcements(),[polite('Saved 10 times')],'status is atomic: the whole region');
 add.click();add.click();t.advance(500);
 assert.deepEqual(t.announcements().slice(1),[polite('Saved 12 times')]);
 t.dispose();
});

test('polite: continuous changes are collected for at most 1 s; the same text twice in a row is not repeated',()=>{
 const n=signal(0);
 const t=renderTest(()=>View({use:[a11y({live:'polite',atomic:true})],children:['Progress ',expression(()=>n.value)]}),{accessibility:true});
 assert.equal(POLITE_MAX_MS,1000);
 for(let i=1;i<=15;i++){n.value=i;t.advance(100);}
 assert.deepEqual(t.announcements(),[polite('Progress 10')],'announced after 1 s even though changes kept coming');
 t.advance(200);assert.deepEqual(t.announcements(),[polite('Progress 10'),polite('Progress 15')]);
 n.value=16;n.value=15;t.advance(200);
 assert.equal(t.announcements().length,2,'unchanged text is not announced again');
 t.dispose();
});

test('assertive: at the end of the frame, last change of the region wins; alert inserted with content is announced (Q5)',()=>{
 const error=signal(''),alerts=signal([]);
 const t=renderTest(()=>[
  View({use:[a11y({live:'assertive'})],children:expression(()=>error.value)}),
  For({get each(){return alerts.value;},children:a=>View({use:[a11y({role:'alert'})],children:a})}),
 ],{accessibility:true});
 error.value='Wrong password';error.value='Account locked';
 assert.deepEqual(t.announcements(),[assertive('Account locked')]);
 alerts.value=['Disk full'];
 assert.deepEqual(t.announcements().slice(1),[assertive('Disk full')]);
 // Changes inside one frame are not diffed against the previous frame: the region changed, its final text is announced.
 error.value='x';error.value='Account locked';
 assert.deepEqual(t.announcements().slice(2),[assertive('Account locked')]);
 t.dispose();
});

test('non-atomic regions announce the changed nodes in tree order; additions and text by default, removals with aria-relevant',()=>{
 const lines=signal(['one']),title=signal('Log');
 const t=renderTest(()=>[
  View({use:[a11y({role:'log'})],children:[Text({children:expression(()=>title.value)}),For({get each(){return lines.value;},children:l=>Text({children:l})})]}),
  View({use:[a11y({live:'polite',relevant:'removals'})],children:For({get each(){return lines.value;},children:l=>Text({children:l})})}),
  View({use:[a11y({live:'polite',relevant:'all'})],children:For({get each(){return lines.value;},children:l=>Text({children:'all '+l})})}),
 ],{accessibility:true});
 lines.value=['one','two','three'];t.advance(120);
 assert.deepEqual(t.announcements(),[polite('two three'),polite('all two all three')]);
 title.value='Log 2';lines.value=['three'];t.advance(120);
 assert.deepEqual(t.announcements().slice(2),[polite('Log 2'),polite('one two'),polite('all one all two')]);
 t.dispose();
});

test('aria-busy holds a region until it is false; aria-live="off", hidden regions and changes before activation are silent',()=>{
 const busy=signal(true),text=signal('a'),hidden=signal(false);
 const t=renderTest(()=>[
  View({use:[a11y({live:'polite',get busy(){return busy.value;}})],children:[Text({children:expression(()=>text.value)})]}),
  View({use:[a11y({live:'off'})],children:expression(()=>'off '+text.value)}),
  View({use:[a11y({role:'timer'})],children:expression(()=>'timer '+text.value)}),
  View({use:[a11y({role:'status',get hidden(){return hidden.value;}})],children:expression(()=>'hidden '+text.value)}),
 ]);
 text.value='before';
 assert.deepEqual(t.announcements(),[],'activated by this call: earlier changes are not announced');
 hidden.value=true;text.value='b';t.advance(500);
 assert.deepEqual(t.announcements(),[],'busy, off, timer and hidden regions are silent');
 text.value='c';busy.value=false;t.advance(120);
 assert.deepEqual(t.announcements(),[polite('c')],'held changes are announced once the region is no longer busy');
 t.dispose();
});

test('an inner aria-live="off" stops a region; elements contribute aria-label / content; a region removed in the same frame is silent',()=>{
 const n=signal(0),show=signal(true);
 const t=renderTest(()=>[
  View({use:[a11y({live:'polite'})],children:[View({use:[a11y({live:'off'})],children:expression(()=>'inner '+n.value)}),Show({get when(){return n.value>0;},children:()=>Button({use:[a11y({label:'Undo'})],'children':'↶'})})]}),
  Show({get when(){return show.value;},children:()=>View({use:[a11y({role:'status'})],children:expression(()=>'status '+n.value)})}),
 ],{accessibility:true});
 n.value=1;show.value=false;t.advance(120);
 assert.deepEqual(t.announcements(),[polite('Undo')]);
 t.dispose();
});

test('the same words are said again once the region was emptied', () => {
  const shown = signal(true);
  const t = renderTest(() => View({ use: [a11y({ live: 'polite' })], children: expression(() => shown.value ? Text({ children: 'Saved' }) : null) }), { accessibility: true });
  const toggle = () => { shown.value = !shown.value; t.advance(2000); };
  toggle(); toggle(); toggle(); toggle();
  assert.deepEqual(t.announcements().map(a => a.text), ['Saved', 'Saved']);
  t.dispose();
});
