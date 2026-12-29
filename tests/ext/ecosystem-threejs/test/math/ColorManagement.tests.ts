// Ported to the Typelith subset from three.js r186, test/unit/src/math/ColorManagement.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { ColorManagement } from '../../src/math/ColorManagement.js';

QUnit.module( 'Maths', () => {

	QUnit.module( 'ColorManagement', () => {

		// PROPERTIES
		QUnit.test( 'enabled', ( assert: Assert ) => {

			assert.strictEqual(
				ColorManagement.enabled, true,
				'ColorManagement.enabled is true by default.'
			);

		} );

	} );

} );

QUnit.done();
