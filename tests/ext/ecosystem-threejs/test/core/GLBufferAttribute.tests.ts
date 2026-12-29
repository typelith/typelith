// Ported to the Typelith subset from three.js r186, test/unit/src/core/GLBufferAttribute.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { GLBufferAttribute } from '../../src/core/GLBufferAttribute.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'GLBufferAttribute', () => {

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			const object = new GLBufferAttribute();
			assert.ok( object, 'Can instantiate a GLBufferAttribute.' );

		} );

		// PUBLIC
		QUnit.test( 'isGLBufferAttribute', ( assert: Assert ) => {

			const object = new GLBufferAttribute();
			assert.ok(
				object.isGLBufferAttribute,
				'GLBufferAttribute.isGLBufferAttribute should be true'
			);

		} );

	} );

} );

QUnit.done();
