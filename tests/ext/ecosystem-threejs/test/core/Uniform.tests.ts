// Ported to the Typelith subset from three.js r186, test/unit/src/core/Uniform.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { Uniform } from '../../src/core/Uniform.js';
import { Vector3 } from '../../src/math/Vector3.js';
import {
	x,
	y,
	z
} from '../utils/math-constants.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'Uniform', () => {

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			let a;
			const b = new Vector3( x, y, z );

			a = new Uniform( 5 );
			assert.strictEqual( a.value, 5, 'New constructor works with simple values' );

			a = new Uniform( b );
			assert.ok( ( a.value as Vector3 ).equals( b ), 'New constructor works with complex values' );

		} );

		// PUBLIC
		QUnit.test( 'clone', ( assert: Assert ) => {

			let a = new Uniform( 23 );
			let b = a.clone();

			assert.strictEqual( b.value, a.value, 'clone() with simple values works' );

			a = new Uniform( new Vector3( 1, 2, 3 ) );
			b = a.clone();

			assert.ok( ( b.value as Vector3 ).equals( a.value as Vector3 ), 'clone() with complex values works' );

		} );

	} );

} );

QUnit.done();
