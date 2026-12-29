import { readFileSync } from "node:fs";
// T1's session mirror (TextInputMirror): event order of delta batches, controlled value reconciliation and native batch encoding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Segments } from '../../dist/host/protocol/segments.js';
import {TextInputMirror,INPUT_TYPES,COMP_START,COMP_UPDATE,COMP_END,ORIGIN_IME,ORIGIN_KEY,ORIGIN_PROGRAM,REWRITE_APPLIED,REWRITE_PENDING,REWRITE_DROPPED} from '../../dist/text-input/index.js';

function transport(){const sent=[];return {sent,rewrite:(...a)=>sent.push(['rewrite',...a]),setSelection:(...a)=>sent.push(['setSelection',...a]),ack:(...a)=>sent.push(['ack',...a])};}
const op=(rev,start,end,text,inputType,comp,anchor,focus,ms=-1,me=-1,origin=ORIGIN_IME)=>({rev,start,end,text,origin,inputType,comp,anchor,focus,markedStart:ms,markedEnd:me});
const batch=(sid,fromRev,ops,acks=[])=>{const last=ops[ops.length-1];return {sid,fromRev,toRev:last?last.rev:fromRev,anchor:last?last.anchor:0,focus:last?last.focus:0,markedStart:last?last.markedStart:-1,markedEnd:last?last.markedEnd:-1,ops,acks};};
const show=e=>e.type+(e.inputType?' '+e.inputType:'')+(e.data===null?' null':' '+JSON.stringify(e.data))+(e.isComposing?' composing':'');

test('pinyin n → ni → 你: composition events in the design order with the mirror updated between beforeinput and input',()=>{
 const t=transport(),s=new TextInputMirror(1,'',0,0,-1,-1,0,t),events=[],values=[];
 const dispatch=e=>{events.push(show(e));values.push(e.type+'='+s.text);};
 assert.equal(s.applyBatch(batch(1,0,[op(1,0,0,'n','insertCompositionText',COMP_START|COMP_UPDATE,1,1,0,1)]),dispatch),true);
 assert.equal(s.applyBatch(batch(1,1,[op(2,0,1,'ni','insertCompositionText',COMP_UPDATE,2,2,0,2)]),dispatch),true);
 assert.equal(s.composing,true);
 s.applyBatch(batch(1,2,[op(3,0,2,'你','insertCompositionText',COMP_END,1,1)]),dispatch);
 assert.deepEqual(events,[
  'compositionstart "" composing','beforeinput insertCompositionText "n" composing','compositionupdate "n" composing','input insertCompositionText "n" composing','selectionchange null',
  'beforeinput insertCompositionText "ni" composing','compositionupdate "ni" composing','input insertCompositionText "ni" composing','selectionchange null',
  'beforeinput insertCompositionText "你" composing','compositionupdate "你" composing','input insertCompositionText "你" composing','compositionend "你"','selectionchange null']);
 // beforeinput sees the value before the op, input after it
 assert.equal(values[1],'beforeinput=');assert.equal(values[3],'input=n');
 assert.equal(s.text,'你');assert.equal(s.rev,3);assert.equal(s.composing,false);assert.equal(s.selectionStart,1);
});

test('deletes carry null data; program echoes are silent; unmark without a text change ends with the marked text',()=>{
 const s=new TextInputMirror(4,'abc',3,3,-1,-1,10,transport()),events=[];
 s.applyBatch(batch(4,10,[op(11,2,3,'','deleteContentBackward',0,2,2,-1,-1,ORIGIN_KEY)]),e=>events.push(show(e)));
 s.applyBatch(batch(4,11,[op(12,0,1,'A','insertReplacementText',0,2,2,-1,-1,ORIGIN_PROGRAM)]),e=>events.push(show(e)));
 assert.deepEqual(events,['beforeinput deleteContentBackward null','input deleteContentBackward null','selectionchange null']);
 assert.equal(s.text,'Ab');
 events.length=0;
 s.applyBatch(batch(4,12,[op(13,2,2,'x','insertCompositionText',COMP_START|COMP_UPDATE,3,3,2,3)]),e=>events.push(show(e)));
 s.applyBatch(batch(4,13,[op(14,0,0,'','',COMP_END,3,3)]),e=>events.push(show(e)));
 assert.equal(events.at(-1),'compositionend "x"');
 // a lost batch asks for a resync
 assert.equal(s.applyBatch(batch(4,99,[op(100,0,0,'z','insertText',0,1,1)]),()=>{}),false);
 assert.equal(s.text,'Abx');
});

test('reconcile sends one min-diff rewrite with baseRev; PENDING keeps it in flight, the final ack clears it',()=>{
 const t=transport(),s=new TextInputMirror(2,'ab',2,2,-1,-1,2,t);
 assert.equal(s.reconcile('ab'),false);
 assert.equal(s.reconcile('AB'),true);
 assert.deepEqual(t.sent,[['rewrite',2,2,0,2,'AB',false]]);
 assert.equal(s.inflight,2);
 assert.equal(s.reconcile('ABC'),false,'at most one rewrite in flight');
 s.applyBatch({sid:2,fromRev:2,toRev:2,anchor:2,focus:2,markedStart:-1,markedEnd:-1,ops:[],acks:[{baseRev:2,status:REWRITE_PENDING,rev:0}]},()=>{});
 assert.equal(s.inflight,2);
 s.applyBatch({sid:2,fromRev:2,toRev:2,anchor:2,focus:2,markedStart:-1,markedEnd:-1,ops:[],acks:[{baseRev:2,status:REWRITE_DROPPED,rev:0}]},()=>{});
 assert.equal(s.inflight,-1);
 // common prefix and suffix are kept: only the middle travels
 t.sent.length=0;s.text='hello world';s.rev=5;
 s.reconcile('hello brave world');
 assert.deepEqual(t.sent,[['rewrite',2,5,6,6,'brave ',false]]);
 s.applyBatch(batch(2,5,[op(6,6,6,'brave ','insertReplacementText',0,17,17,-1,-1,ORIGIN_PROGRAM)],[{baseRev:5,status:REWRITE_APPLIED,rev:6}]),()=>{});
 assert.equal(s.inflight,-1);assert.equal(s.text,'hello brave world');
 // surrogate pairs are not split: 😀 and 😁 share the high surrogate
 t.sent.length=0;s.text='x😀';s.rev=7;s.reconcile('x😁');
 assert.deepEqual(t.sent.at(-1).slice(3),[1,3,'😁',false]);
 // setRangeText / setSelectionRange go through the transport with the mirror's rev
 const u=transport(),r=new TextInputMirror(3,'abc',0,0,-1,-1,9,u);
 r.replace(1,2,'ZZ');r.setSelection(0,3);
 assert.deepEqual(u.sent,[['rewrite',3,9,1,2,'ZZ',false],['setSelection',3,9,0,3,7]]);
 assert.equal(r.requested,'aZZc');
});

test('pollEdit reads the native edit segment',()=>{
 const frame=readFileSync(new URL('ui-events.bin',import.meta.url));
 const packet=readFileSync(new URL('edit-events.bin',import.meta.url));
 const ui=new SharedArrayBuffer(frame.length), edits=new SharedArrayBuffer(64+packet.length);
 let ready=false,reads=0;
 const segments=new Segments({eventBuffer:edit=>{if(edit)reads++;return edit?edits:ui;},pollEventSegment:()=>+ready},()=>{});
 assert.equal(segments.pollEdit(),null);
 assert.equal(reads,0);
 new Uint8Array(ui).set(frame);
 new Uint32Array(ui)[18]=1;
 new Uint8Array(edits,64).set(packet);
 new Uint32Array(edits)[0]=2;
 ready=true;
 const b=segments.pollEdit();
 assert.equal(reads,1);
 assert.equal(new Uint32Array(ui)[0],0);
 assert.ok(new Uint8Array(edits).every(v=>v===0));
 assert.deepEqual({sid:b.sid,fromRev:b.fromRev,toRev:b.toRev,anchor:b.anchor,focus:b.focus,markedStart:b.markedStart,markedEnd:b.markedEnd},{sid:7,fromRev:3,toRev:5,anchor:1,focus:1,markedStart:-1,markedEnd:-1});
 assert.deepEqual(b.acks,[{baseRev:3,status:0,rev:5}]);
 assert.deepEqual(b.ops.map(o=>[o.rev,o.start,o.end,o.text,o.inputType,o.comp,o.markedStart,o.markedEnd]),[[4,0,0,'a','insertText',0,-1,-1],[5,1,1,'😀','insertCompositionText',3,1,3]]);
});
