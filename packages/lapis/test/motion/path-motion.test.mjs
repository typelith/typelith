// @lith-internals
// motion animates a <Path>'s trim / dash offset (strokeStart / strokeEnd / strokeDashoffset). Without a MotionValue the
// frame track writes the attribute; with one, the target drives the value (native: on the compositor thread).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Path} from '../../dist/index.js';
import {animate, motionValue} from '../../dist/motion.js';
import {renderHost} from '../../dist/runtime/runtime.js';
import {TestingHost} from '../../dist/host/testing/testing.js';
const settle=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};

test('Path animates strokeEnd through the attribute, and drives a bound MotionValue',async()=>{
  const host=new TestingHost();
  const bound=motionValue(0);
  const app=renderHost(()=>[
    Path({d:'M0 0H10',stroke:'#000',use:animate({initial:{strokeEnd:0},animate:{strokeEnd:1,strokeDashoffset:4},transition:{type:false}})}),
    Path({d:'M0 0H10',stroke:'#000',strokeStart:bound,use:animate({strokeStart:bound,animate:{strokeStart:0.5},transition:{type:false}})}),
  ],host,0);
  await settle();
  const paths=host.nodes.filter(n=>n.kind==='path');
  assert.equal(paths.length,2);
  assert.equal(paths[0].attributes.get('d'),'M0 0H10');
  assert.equal(paths[0].attributes.get('strokeEnd'),'1');
  assert.equal(paths[0].attributes.get('strokeDashoffset'),'4');
  assert.equal(bound.value,0.5);
  assert.equal(paths[1].attributes.get('strokeStart'),'0.5');
  await app[Symbol.asyncDispose]();
});
