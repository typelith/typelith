// Design language S4: <UI.Overrides> restyles @lapisui/kit by recipe name, in place, nested, through portals and in confirm().
import test from 'node:test';
import assert from 'node:assert/strict';
import { Button } from '@lapisui/primitives';
import { cls } from '@lapisui/core';
import { signal } from '@lapisui/core/signals';
import { renderTest } from '@lapisui/core/testing';
import * as U from '@lapisui/kit';

const classes = n => n.element.attributes.get('class');
const tall = U.defineOverrides({ Button: { base: cls('h-12'), variants: { variant: { primary: cls('bg-accent') } } } });
const wide = U.defineOverrides({ Button: { slots: { root: cls('px-8') } } });

test('switching the value restyles in place; nested providers apply inner over outer', () => {
  const value = signal(tall);
  const t = renderTest(() => U.UI.Overrides({ get value() { return value.value; }, children: [
    U.Button({ children: 'Outer', class: 'mx-1' }),
    U.UI.Overrides({ value: wide, children: U.Button({ children: 'Inner' }) }),
  ] }));
  try {
    const outer = t.getByRole('button', { name: 'Outer' }), inner = t.getByRole('button', { name: 'Inner' });
    const before = outer.element;
    // recipe → override layers (outermost first) → the caller's class
    assert.match(classes(outer), /bg-primary .*h-control-md px-4 text-control rounded-lg h-12 bg-accent mx-1$/);
    assert.match(classes(inner), /h-12 bg-accent px-8$/);
    value.value = U.defineOverrides({ Button: { base: cls('h-8') } });
    assert.equal(outer.element, before);
    assert.match(classes(outer), /rounded-lg h-8 mx-1$/);
    assert.match(classes(inner), /rounded-lg h-8 px-8$/);
    value.value = U.defineOverrides({});
    assert.match(classes(outer), /rounded-lg mx-1$/);
  } finally { t.dispose(); }
});

test('a portal inherits the overrides of where it is declared', () => {
  const t = renderTest(() => U.UI.Overrides({ value: U.defineOverrides({ Dialog: { slots: { content: cls('p-8') } }, Parts: { slots: { popup: cls('p-4') } } }), children: [
    U.Dialog({ defaultOpen: true, children: U.Dialog.Portal({ children: U.Dialog.Popup({ children: U.Dialog.Title({ children: 'Hi' }) }) }) }),
    U.Popover({ defaultOpen: true, children: [U.Popover.Trigger({ children: 'More' }), U.Popover.Content({ children: 'Body' })] }),
  ] }));
  try {
    const dialogs = t.getAllByRole('dialog').map(classes);
    assert.ok(dialogs.some(c => /rounded-xl shadow-lg .*p-8$/.test(c)), dialogs.join('\n'));
    assert.ok(dialogs.some(c => /shadow-md p-4$/.test(c)), dialogs.join('\n'));
  } finally { t.dispose(); }
});

test('confirm() from an event handler takes the window overrides, and the defaults without a provider', async () => {
  let result;
  const ask = () => Button({ children: 'Ask', onClick: () => { result = U.confirm('Proceed?'); } });
  const t = renderTest(() => U.UI.Overrides({ value: U.defineOverrides({ Dialog: { slots: { content: cls('p-8') } }, Button: { base: cls('h-12') } }), children: ask() }));
  try {
    t.getByRole('button', { name: 'Ask' }).click();
    assert.match(classes(t.getByRole('alertdialog')), /p-8$/);
    assert.match(classes(t.getByRole('button', { name: 'OK' })), /h-12/);
    t.getByRole('button', { name: 'OK' }).click();
    assert.equal(await result, true);
  } finally { t.dispose(); }
  const plain = renderTest(ask);
  try {
    plain.getByRole('button', { name: 'Ask' }).click();
    assert.doesNotMatch(classes(plain.getByRole('alertdialog')), /p-8/);
    plain.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await result, false);
  } finally { plain.dispose(); }
});

test('confirm() without a title takes the window\'s Parts override for its message; an avatar\'s initials keep a character whole', async () => {
  let result;
  const t = renderTest(() => U.UI.Overrides({ value: U.defineOverrides({ Parts: { slots: { message: cls('p-4') } } }), children: [
    Button({ children: 'Ask', onClick: () => { result = U.confirm('Proceed?'); } }), U.Avatar({ alt: 'a😀' })] }));
  try {
    assert.equal(t.getByRole('img').text, 'a😀');
    t.getByRole('button', { name: 'Ask' }).click();
    assert.match(classes(t.getByText('Proceed?')), /p-4/);
    t.getByRole('button', { name: 'OK' }).click(); await result;
  } finally { t.dispose(); }
});
