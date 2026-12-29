import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { checkDbusDescriptions, copiedDescription } from '../gates/dbus-descriptions.mjs';

test('a description with a license or copyright line of another project is refused; other XML is not looked at', () => {
  const body = '<node>\n<interface name="a.B"/>\n</node>';
  assert.equal(copiedDescription(body), undefined);
  assert.equal(copiedDescription('<feed>Copyright, under the GPL</feed>'), undefined);
  for (const line of ['SPDX-License-Identifier: LGPL-2.1-or-later', 'Copyright (C) 2018 Red Hat, Inc.', 'the GNU Lesser General Public License', 'GPLv3'])
    assert.match(copiedDescription(`<!--\n ${line}\n-->\n${body}`), /^line 2 says/);
  assert.deepEqual(checkDbusDescriptions(resolve(import.meta.dirname, '../..')), []);
});
