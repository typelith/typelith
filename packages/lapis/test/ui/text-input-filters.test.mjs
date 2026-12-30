// Filter rules of @lapisui/core/input (data, encoding) and their TS execution (same cases as the tests of crates/lapis-edit/src/filter.rs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {charset,mask,letterCase,maxLength,singleLine,encodeFilters,decodeFilters} from '../../dist/text-input/filters.js';
import {applyFilters} from '../../dist/text-input/filter-engine.js';

const run=(filters,text,a,b,ins)=>{const e=applyFilters(filters,text,a,b,ins,0,true);return e===null?null:[text.slice(0,e.start)+e.text+text.slice(e.end),e.caret];};

test('rules are plain data and round-trip through the FFI encoding',()=>{
 const list=[maxLength(8),charset('[0-9a-fA-F-]'),singleLine(),mask('###-####'),letterCase('upper')];
 assert.deepEqual(list[1],{kind:'charset',spec:'[0-9a-fA-F-]'});
 const spec=encodeFilters(list);
 assert.equal(spec,'maxLength\u001f8\u001echarset\u001f[0-9a-fA-F-]\u001esingleLine\u001emask\u001f###-####\u001etransform\u001fupper');
 assert.deepEqual(decodeFilters(spec),list);
 assert.deepEqual(decodeFilters(''),[]);
});

test('maxLength counts UTF-16 units and cuts at grapheme boundaries; composition does not count',()=>{
 const f=[maxLength(4)];
 assert.deepEqual(run(f,'ab',2,2,'cde'),['abcd',4]);
 assert.equal(run(f,'abcd',4,4,'x'),null);
 assert.equal(run(f,'abc',3,3,'😀'),null);
 assert.deepEqual(run(f,'abcd',1,3,'xyz'),['axyd',3]);
 // a grapheme that does not fit does not take the selected text away; a deletion still does
 assert.equal(run(f,'abcd',1,2,'😀'),null);
 assert.equal(run(f,'abcd',1,3,'👩‍👩‍👧'),null);
 assert.deepEqual(run(f,'abcd',1,2,''),['acd',1]);
 // two units of composition in 'ab|xy' do not count
 assert.deepEqual(applyFilters(f,'abxy',2,2,'cd',2,false),{start:2,end:2,text:'cd',caret:4});
});

test('charset folds fullwidth digits for digits/decimal; classes, negation and transform',()=>{
 assert.deepEqual(run([charset('digits')],'',0,0,'１２a3'),['123',3]);
 assert.equal(run([charset('digits')],'1',1,1,'x'),null);
 assert.deepEqual(run([charset('[0-9a-fA-F]'),letterCase('upper')],'',0,0,'c0ffee!z'),['C0FFEE',6]);
 assert.deepEqual(run([charset('[^ ]')],'',0,0,'a b'),['ab',2]);
 assert.deepEqual(run([charset('decimal')],'',0,0,'１．５x'),['1.5',3]);
});

test('singleLine maps line breaks to spaces',()=>{
 assert.deepEqual(run([singleLine()],'',0,0,'a\r\nb\nc\rd'),['a b c d',7]);
});

test('mask fills literals, skips them on delete and drops what does not fit',()=>{
 const f=[mask('###-####')];
 assert.deepEqual(run(f,'',0,0,'1234567'),['123-4567',8]);
 assert.deepEqual(run(f,'123',3,3,'4'),['123-4',5]);
 assert.deepEqual(run(f,'12',2,2,'3'),['123',3]);
 assert.deepEqual(run(f,'123-4',3,4,''),['124',2]);
 assert.equal(run(f,'12',2,2,'x'),null);
 assert.deepEqual(run(f,'123-4567',1,1,'9'),['192-3456',2]);
 assert.deepEqual(run(f,'123',3,3,'９'),['123-9',5]);
 assert.deepEqual(run(f,'123',1,2,'2'),['123',2]);
 assert.deepEqual(run([mask('###')],'222',1,1,'２'),['222',2]);
 assert.equal(run(f,'123',1,2,'你'),null);
});

test('what a slot of a mask takes is one rule (crates/lapis-edit/src/filter.rs runs the same cases)',()=>{
 const cases=readFileSync(new URL('../fixtures/mask-cases.tsv',import.meta.url),'utf8').trimEnd().split('\n');
 assert.ok(cases.length>20);
 for(const line of cases){
  const [slot,code,takes]=line.split('\t'),c=String.fromCodePoint(parseInt(code,16));
  assert.equal(run([mask(slot)],'',0,0,c)?.[0]??null,takes==='1'?c:null,line);
 }
});

test('bad specs are rejected when the rule is built or decoded',()=>{
 assert.throws(()=>charset('letters'),/charset/);
 assert.throws(()=>charset('[z-a]'),/reversed/);
 assert.throws(()=>mask(''),/empty/);
 assert.throws(()=>maxLength(-1),/maxLength/);
 assert.throws(()=>decodeFilters('transform\u001ftitle'),/transform/);
 assert.throws(()=>decodeFilters('bogus'),/unknown filter/);
});
test('a mask keeps what is still legal where it is (crates/lapis-edit/src/filter.rs runs the same cases)',()=>{
 const cases=readFileSync(new URL('../fixtures/mask-edits.tsv',import.meta.url),'utf8').trimEnd().split('\n');
 for(const line of cases){
  const [spec,max,before,a,b,ins,after]=line.split('\t'),rules=max?[mask(spec),maxLength(Number(max))]:[mask(spec)];
  assert.equal(run(rules,before,Number(a),Number(b),ins)?.[0]??'refused',after,line);
 }
});

test('what a named charset keeps of signs and separators (crates/lapis-edit/src/filter.rs runs the same cases)',()=>{
 const cases=readFileSync(new URL('../fixtures/charset-cases.tsv',import.meta.url),'utf8').trimEnd().split('\n');
 assert.ok(cases.length>8);
 for(const line of cases){
  const [spec,typed,kept]=line.split('\t');
  assert.equal(run([charset(spec)],'',0,0,typed)?.[0],kept,line);
 }
});
