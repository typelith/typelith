import test from 'node:test';
import assert from 'node:assert/strict';
import { Link, render, renderScenes } from '@lapisui/core';
import { renderTest, renderNativeTest } from '@lapisui/core/testing';
import * as registrations from '@lapisui/core/compiler-runtime';

test('web compiler-runtime exposes only compiler-emitted entry points (registrations, recipe decoder, the Web spread merge) and never substitutes a simulated native surface', () => {
  assert.deepEqual(Object.keys(registrations).sort(), ['componentChild', 'hostProps', 'mergeProps', 'recipeFromJSON', 'registerWebClasses', 'registerWebFonts', 'restProps']);
  assert.throws(() => render(() => null), /DOM target/);
  assert.throws(() => renderNativeTest(() => null), /native Lapis runtime/);
  assert.throws(() => renderScenes(() => () => null), /native scene host/);
});

test('link activation belongs to the render root and respects cancellation', () => {
  const calls = [];
  const mount = name => renderTest(() => [
    Link({id:'ok',href:'/home'}),
    Link({id:'cancel',href:'/cancel',onClick:e=>e.preventDefault()}),
    Link({id:'off',href:'/disabled',disabled:true}),
  ], {links:{activate:href=>calls.push(name+href)}});
  const a = mount('a'), b = mount('b');
  for (const app of [b,a]) {
    for (const id of ['ok','cancel','off']) app.find(Link,{id}).click();
    app.dispose();
  }
  assert.deepEqual(calls, ['b/home','a/home']);
});
