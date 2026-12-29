// @lith-internals
// The shared Dispatcher (Web and testing hosts) honours Event.bubbles like the native host and browsers: a non-bubbling
// event (focus, blur, scroll, pointerenter/leave, load, error) reaches only its target; bubbling events still reach the ancestors.
import test from 'node:test';
import assert from 'node:assert/strict';
import {View} from '../../dist/index.js';
import {renderTest} from '../../dist/testing.js';

test('testing host: focus does not bubble to an ancestor focus listener; click does', () => {
  const log = [];
  const t = renderTest(() => View({id: 'parent', onFocus: () => log.push('parent focus'), onClick: () => log.push('parent click'),
    children: View({id: 'child', tabIndex: 0, onFocus: () => log.push('child focus'), onClick: () => log.push('child click')})}));
  const child = t.find('view', {id: 'child'});
  child.focus();
  assert.deepEqual(log, ['child focus']);
  child.click();
  assert.deepEqual(log, ['child focus', 'child click', 'parent click']);
  t.dispose();
});
