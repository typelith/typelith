// Ported to the Typelith subset from three.js r186, test/unit/src/math/interpolants/DiscreteInterpolant.tests.js. MIT, see LICENSE.
import { QUnit } from '../../qunit.js';
import type { Assert } from '../../qunit.js';
import { DiscreteInterpolant } from '../../../src/math/interpolants/DiscreteInterpolant.js';

import { Interpolant } from '../../../src/math/Interpolant.js';

QUnit.module( 'Maths', () => {

	QUnit.module( 'Interpolants', () => {

		QUnit.module( 'DiscreteInterpolant', () => {

			// INHERITANCE
			QUnit.test( 'Extending', ( assert: Assert ) => {

				const object = new DiscreteInterpolant( null, [ 1, 11, 2, 22, 3, 33 ], 2, [] );
				assert.strictEqual(
					object instanceof Interpolant, true,
					'DiscreteInterpolant extends from Interpolant'
				);

			} );

			// INSTANCING
			QUnit.test( 'Instancing', ( assert: Assert ) => {

				// parameterPositions, sampleValues, sampleSize, resultBuffer
				const object = new DiscreteInterpolant( null, [ 1, 11, 2, 22, 3, 33 ], 2, [] );
				assert.ok( object, 'Can instantiate a DiscreteInterpolant.' );

			} );

			// PRIVATE - TEMPLATE METHODS

		} );

	} );

} );

QUnit.done();
