// IME simulation, filter rules, uncontrolled inputs and element methods of the @lapisui/core/testing memory host; attribute mapping and beforeinput filtering of the Web host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {render,Input,TextArea} from '../../dist/index.js';
import {jsx} from '../../dist/jsx-runtime.js';
import '../../dist/web.js';
import {renderTest} from '../../dist/testing.js';
import {signal} from '../../dist/signals/index.js';
import {charset,mask,letterCase} from '../../dist/text-input/filters.js';
import {filterBeforeInput,filterCommitted,webFieldAttribute} from '../../dist/host/web/web-input.js';

const recorder=log=>{const on=kind=>e=>log.push(kind+(e.inputType?' '+e.inputType:'')+(e.data===null||e.data===undefined?'':' '+JSON.stringify(e.data))+(kind==='beforeinput'?' '+JSON.stringify(e.getTargetRanges().map(r=>[r.startOffset,r.endOffset])):'')+' ='+e.currentTarget.value);
 return {onBeforeInput:on('beforeinput'),onInput:on('input'),onCompositionStart:on('compositionstart'),onCompositionUpdate:on('compositionupdate'),onCompositionEnd:on('compositionend')};};

test('memory host: pinyin composition events in the design order, then filters apply on commit',()=>{
 const log=[];
 const t=renderTest(()=>jsx(Input,{maxLength:3,...recorder(log)}));
 const box=t.find(Input);box.focus();
 box.type('ab');
 log.length=0;
 box.ime().compose('n').compose('ni',{select:[2,2]});
 assert.equal(box.element.value,'abni','the composition is not filtered or counted');
 box.ime().commit('你好');
 assert.deepEqual(log,[
  'compositionstart "" =ab','beforeinput insertCompositionText "n" [[2,2]] =ab','compositionupdate "n" =abn','input insertCompositionText "n" =abn',
  'beforeinput insertCompositionText "ni" [[2,3]] =abn','compositionupdate "ni" =abni','input insertCompositionText "ni" =abni',
  'beforeinput insertCompositionText "你" [[2,4]] =abni','compositionupdate "你" =ab你','input insertCompositionText "你" =ab你','compositionend "你" =ab你']);
 assert.equal(box.element.value,'ab你','maxLength cuts the committed text');
 assert.equal(box.element.selectionStart,3);
 t.dispose();
});

test('memory host: cancel restores the replaced selection; Escape and Enter end a composition',()=>{
 const t=renderTest(()=>jsx(Input,{defaultValue:'hello'}));const box=t.find(Input);
 box.select(1,4);box.ime().compose('x');assert.equal(box.element.value,'hxo');
 box.ime().cancel();assert.equal(box.element.value,'hello');assert.deepEqual([box.element.selectionStart,box.element.selectionEnd],[1,4]);
 box.ime().compose('k');box.key('Escape');assert.equal(box.element.value,'hello');
 box.element.setSelectionRange(5,5);box.ime().compose('か');box.key('Enter');assert.equal(box.element.value,'helloか');
 t.dispose();
});

test('memory host: typed text goes through filter/maxLength/singleLine with beforeinput then input; deletes are grapheme-wide',()=>{
 const log=[];
 const t=renderTest(()=>[jsx(Input,{id:'pin',filter:[charset('digits')],maxLength:4,...recorder(log)}),jsx(Input,{id:'phone',filter:[mask('###-####')]}),jsx(TextArea,{id:'area',filter:[letterCase('upper')]}),jsx(Input,{id:'emoji'})]);
 const pin=t.find(Input,{id:'pin'});
 pin.type('1a２345');
 assert.equal(pin.element.value,'1234');
 assert.deepEqual(log.slice(0,2),['beforeinput insertText "1" [[0,0]] =','input insertText "1" =1']);
 assert.equal(log.filter(l=>l.startsWith('input')).length,4,'rejected keys dispatch nothing');
 pin.key('Backspace');assert.equal(pin.element.value,'123');assert.equal(log.at(-1),'input deleteContentBackward =123');
 const phone=t.find(Input,{id:'phone'});phone.type('12345');assert.equal(phone.element.value,'123-45');
 phone.key('Backspace');phone.key('Backspace');assert.equal(phone.element.value,'123');
 const area=t.find(TextArea,{id:'area'});area.type('ab');area.key('Enter');area.type('c');assert.equal(area.element.value,'AB\nC');
 const emoji=t.find(Input,{id:'emoji'});emoji.type('a👨‍👩‍👧');emoji.key('Backspace');assert.equal(emoji.element.value,'a');
 emoji.type('xy');emoji.key('ArrowLeft');emoji.key('ArrowLeft',{shiftKey:true});assert.deepEqual([emoji.element.selectionStart,emoji.element.selectionEnd,emoji.element.selectionDirection],[1,2,'backward']);
 emoji.key('Delete');assert.equal(emoji.element.value,'ay');
 t.dispose();
});

test('memory host: uncontrolled defaultValue, controlled value wins, element methods (setRangeText modes, select, selection events)',()=>{
 const v=signal('ctl'),changes=[];
 const t=renderTest(()=>[jsx(Input,{id:'u',defaultValue:'abc',onSelectionChange:()=>changes.push('sel')}),jsx(Input,{id:'c',get value(){return v.value;},defaultValue:'ignored'})]);
 const u=t.find(Input,{id:'u'}).element,c=t.find(Input,{id:'c'}).element;
 assert.equal(u.value,'abc');assert.equal(u.defaultValue,'abc');assert.equal(c.value,'ctl');
 t.find(Input,{id:'u'}).type('!');assert.equal(u.value,'!abc');
 u.defaultValue='zzz';assert.equal(u.value,'!abc','a dirty uncontrolled field keeps the edited value');
 u.select();assert.deepEqual([u.selectionStart,u.selectionEnd],[0,4]);
 u.setSelectionRange(1,1);u.setRangeText('XY',0,1,'preserve');assert.deepEqual([u.value,u.selectionStart],['XYabc',2]);
 u.setRangeText('-',2,2,'select');assert.deepEqual([u.value,u.selectionStart,u.selectionEnd],['XY-abc',2,3]);
 u.setRangeText('','0','1'.length,'start');assert.deepEqual([u.value,u.selectionStart],['Y-abc',0]);
 u.setRangeText('Q',undefined,undefined,'end');assert.deepEqual([u.value,u.selectionStart],['QY-abc',1]);
 u.setSelectionRange(0,2,'backward');assert.equal(u.selectionDirection,'backward');
 assert.ok(changes.length>=4);
 t.dispose();
});

test('web helpers: DOM attribute names and the beforeinput / compositionend decisions',()=>{
 assert.deepEqual(webFieldAttribute('inputMode','numeric'),{name:'inputmode',value:'numeric'});
 assert.deepEqual(webFieldAttribute('autoCorrect','false'),{name:'autocorrect',value:'off'});
 assert.deepEqual(webFieldAttribute('enterKeyHint',null),{name:'enterkeyhint',value:null});
 assert.equal(webFieldAttribute('placeholder','x'),null);
 const digits=[charset('digits')];
 assert.deepEqual(filterBeforeInput(digits,'1',1,1,'insertText','2',false),{kind:'pass'});
 assert.deepEqual(filterBeforeInput(digits,'1',1,1,'insertText','x',false),{kind:'block'});
 assert.deepEqual(filterBeforeInput(digits,'1',1,1,'insertFromPaste','２a3',false),{kind:'replace',start:1,end:1,text:'23',caret:3});
 assert.deepEqual(filterBeforeInput(digits,'1',1,1,'insertCompositionText','x',true),{kind:'pass'},'compositions are left alone');
 const m=[mask('###-####')];
 assert.deepEqual(filterBeforeInput(m,'123',3,3,'insertText','4',false),{kind:'replace',start:3,end:3,text:'-4',caret:5});
 assert.deepEqual(filterBeforeInput(m,'123-4',4,4,'deleteContentBackward',null,false),{kind:'replace',start:2,end:4,text:'',caret:2});
 assert.deepEqual(filterBeforeInput(m,'123-45',6,6,'deleteContentBackward',null,false),{kind:'pass'});
 assert.deepEqual(filterCommitted(digits,'1','1２x',1,3),{kind:'replace',start:1,end:3,text:'2',caret:2});
 assert.deepEqual(filterCommitted(digits,'1','1x',1,2),{kind:'restore',start:1,end:2,text:'',caret:1});
 assert.deepEqual(filterCommitted(digits,'1','12',1,2),{kind:'pass'});
});

test('web host: <input>/<textarea> attributes, defaultValue property and filters on beforeinput',()=>{
 const doc=new Document(),root=doc.createElement('main');doc.body.insertBefore(root,null);const log=[];
 const app=render(()=>[jsx(Input,{inputMode:'numeric',enterKeyHint:'done',autoComplete:'one-time-code',autoCapitalize:'none',autoCorrect:false,spellCheck:false,passwordRules:'minlength: 8;',defaultValue:'1',filter:[charset('digits')],onInput:e=>log.push(e.inputType+' '+e.data)}),jsx(TextArea,{defaultValue:'t'})],root);
 const input=root.childNodes[0],area=root.childNodes[1];
 assert.equal(input.tag,'input');assert.equal(area.tag,'textarea');
 assert.deepEqual(['inputmode','enterkeyhint','autocomplete','autocapitalize','autocorrect','spellcheck','passwordrules'].map(n=>input.attributes.get(n)),['numeric','done','one-time-code','none','off','false','minlength: 8;']);
 assert.equal(input.attributes.has('filter'),false);assert.equal(input.defaultValue,'1');assert.equal(area.defaultValue,'t');
 input.value='1';input.selectionStart=1;input.selectionEnd=1;
 input.setRangeText=(text,start,end)=>{input.value=input.value.slice(0,start)+text+input.value.slice(end);};
 input.setSelectionRange=(a,b)=>{input.selectionStart=a;input.selectionEnd=b;};
 input.dispatchEvent=e=>{input.fire('input',e);return true;};
 const before=(inputType,data,isComposing=false)=>{const e=new Event('beforeinput',{bubbles:true,cancelable:true});Object.assign(e,{inputType,data,isComposing});return input.fire('beforeinput',e);};
 assert.equal(before('insertText','x').defaultPrevented,true);assert.equal(input.value,'1');
 assert.equal(before('insertText','2').defaultPrevented,false,'allowed edits are left to the browser');
 assert.equal(before('insertFromPaste','３a4').defaultPrevented,true);assert.equal(input.value,'134');assert.equal(input.selectionStart,3);
 assert.deepEqual(log,['insertFromPaste 34']);
 // composition: nothing during it, one correction after compositionend
 input.fire('compositionstart');assert.equal(before('insertCompositionText','ｘ',true).defaultPrevented,false);
 input.value='134５ｘ';input.selectionStart=input.selectionEnd=5;input.fire('compositionend');
 assert.equal(input.value,'1345');
 app.dispose();
});
