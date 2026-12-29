// Ported to the Typelith subset from three.js r186, test/unit/src/core/UniformsGroup.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { UniformsGroup } from '../../src/core/UniformsGroup.js';

import { EventDispatcher } from '../../src/core/EventDispatcher.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'UniformsGroup', () => {

		// INHERITANCE
		QUnit.test( 'Extending', ( assert: Assert ) => {

			const object = new UniformsGroup();
			assert.strictEqual(
				object instanceof EventDispatcher, true,
				'UniformsGroup extends from EventDispatcher'
			);

		} );

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			const object = new UniformsGroup();
			assert.ok( object, 'Can instantiate a UniformsGroup.' );

		} );

		// PUBLIC
		QUnit.test( 'isUniformsGroup', ( assert: Assert ) => {

			const object = new UniformsGroup();
			assert.ok(
				object.isUniformsGroup,
				'UniformsGroup.isUniformsGroup should be true'
			);

		} );

		QUnit.test( 'dispose', ( assert: Assert ) => {

			assert.expect( 0 );

			const object = new UniformsGroup();
			object.dispose();

		} );

	} );

} );

QUnit.done();
