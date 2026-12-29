// @lith-internals
// WebHost.remove forgets every per-node record, including a link's defaults, its parked href and the inert mark
// (the three sets kept removed nodes alive for the host's lifetime).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Document} from './dom-fixture.mjs';
import {WebHost} from '../../dist/host/web/web.js';

test('WebHost.remove drops link defaults, parked hrefs and inert marks', () => {
  const doc = new Document(), host = new WebHost(doc.body);
  const link = host.createElement('link');
  host.insert(doc.body, link, null);
  host.setAttribute(link, 'href', '/a');
  host.setAttribute(link, 'disabled', '');
  host.setInert(link, true);
  assert.equal(host.linkDefaults.size, 1);
  assert.equal(host.linkHrefs.size, 1);
  assert.equal(host.inertMarked.size, 1);
  host.remove(link);
  assert.deepEqual([host.linkDefaults.size, host.linkHrefs.size, host.inertMarked.size], [0, 0, 0]);
});
