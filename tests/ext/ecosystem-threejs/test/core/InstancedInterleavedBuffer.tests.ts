// Ported to the Typelith subset from three.js r186, test/unit/src/core/InstancedInterleavedBuffer.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { InstancedInterleavedBuffer } from '../../src/core/InstancedInterleavedBuffer.js';

import { InterleavedBuffer } from '../../src/core/InterleavedBuffer.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'InstancedInterleavedBuffer', () => {

		// INHERITANCE
		QUnit.test( 'Extending', ( assert: Assert ) => {

			const object = new InstancedInterleavedBuffer();
			assert.strictEqual(
				object instanceof InterleavedBuffer, true,
				'InstancedInterleavedBuffer extends from InterleavedBuffer'
			);

		} );

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			const array = new Float32Array( [ 1, 2, 3, 7, 8, 9 ] );
			const instance = new InstancedInterleavedBuffer( array, 3 );

			assert.ok( instance.meshPerAttribute === 1, 'ok' );

		} );

		// PUBLIC
		QUnit.test( 'isInstancedInterleavedBuffer', ( assert: Assert ) => {

			const object = new InstancedInterleavedBuffer();
			assert.ok(
				object.isInstancedInterleavedBuffer,
				'InstancedInterleavedBuffer.isInstancedInterleavedBuffer should be true'
			);

		} );

		QUnit.test( 'copy', ( assert: Assert ) => {

			const array = new Float32Array( [ 1, 2, 3, 7, 8, 9 ] );
			const instance = new InstancedInterleavedBuffer( array, 3 );
			const copiedInstance = instance.copy( instance );

			assert.ok( copiedInstance.meshPerAttribute === 1, 'additional attribute was copied' );

		} );

	} );

} );

QUnit.done();
