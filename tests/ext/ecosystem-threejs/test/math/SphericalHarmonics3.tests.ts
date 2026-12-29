// Ported to the Typelith subset from three.js r186, test/unit/src/math/SphericalHarmonics3.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { SphericalHarmonics3 } from '../../src/math/SphericalHarmonics3.js';

QUnit.module( 'Maths', () => {

	QUnit.module( 'SphericalHarmonics3', () => {

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			const object = new SphericalHarmonics3();
			assert.ok( object, 'Can instantiate a SphericalHarmonics3.' );

		} );

		// PUBLIC
		QUnit.test( 'isSphericalHarmonics3', ( assert: Assert ) => {

			const object = new SphericalHarmonics3();
			assert.ok(
				object.isSphericalHarmonics3,
				'SphericalHarmonics3.isSphericalHarmonics3 should be true'
			);

		} );

		// PUBLIC - STATIC

	} );

} );

QUnit.done();
