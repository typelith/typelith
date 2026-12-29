// Ported to the Typelith subset from three.js r186, test/unit/src/core/InstancedBufferGeometry.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { InstancedBufferGeometry } from '../../src/core/InstancedBufferGeometry.js';

import { BufferGeometry } from '../../src/core/BufferGeometry.js';
import { BufferAttribute } from '../../src/core/BufferAttribute.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'InstancedBufferGeometry', () => {

		class ClonableMock extends BufferAttribute {

			callCount: number = 0;

			override clone(): ClonableMock {

				this.callCount ++;
				return this;

			}

		}

		function createClonableMock(): ClonableMock {

			return new ClonableMock();

		}

		// INHERITANCE
		QUnit.test( 'Extending', ( assert: Assert ) => {

			const object = new InstancedBufferGeometry();
			assert.strictEqual(
				object instanceof BufferGeometry, true,
				'InstancedBufferGeometry extends from BufferGeometry'
			);

		} );

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			const object = new InstancedBufferGeometry();
			assert.ok( object, 'Can instantiate an InstancedBufferGeometry.' );

		} );

		// PROPERTIES
		QUnit.test( 'type', ( assert: Assert ) => {

			const object = new InstancedBufferGeometry();
			assert.ok(
				object.type === 'InstancedBufferGeometry',
				'InstancedBufferGeometry.type should be InstancedBufferGeometry'
			);

		} );

		// PUBLIC
		QUnit.test( 'isInstancedBufferGeometry', ( assert: Assert ) => {

			const object = new InstancedBufferGeometry();
			assert.ok(
				object.isInstancedBufferGeometry,
				'InstancedBufferGeometry.isInstancedBufferGeometry should be true'
			);

		} );

		QUnit.test( 'copy', ( assert: Assert ) => {

			const instanceMock1 = 1;
			const instanceMock2 = 2;
			const indexMock = createClonableMock();
			const defaultAttribute1 = new BufferAttribute( new Float32Array( [ 1 ] ) );
			const defaultAttribute2 = new BufferAttribute( new Float32Array( [ 2 ] ) );

			const instance = new InstancedBufferGeometry();

			instance.addGroup( 0, 10, instanceMock1 );
			instance.addGroup( 10, 5, instanceMock2 );
			instance.setIndex( indexMock );
			instance.setAttribute( 'defaultAttribute1', defaultAttribute1 );
			instance.setAttribute( 'defaultAttribute2', defaultAttribute2 );

			const copiedInstance = new InstancedBufferGeometry().copy( instance );

			assert.ok( copiedInstance instanceof InstancedBufferGeometry, 'the clone has the correct type' );

			assert.equal( copiedInstance.index, indexMock, 'index was copied' );
			assert.equal( ( copiedInstance.index as ClonableMock ).callCount, 1, 'index.clone was called once' );

			assert.ok( copiedInstance.attributes[ 'defaultAttribute1' ] instanceof BufferAttribute, 'attribute was created' );
			assert.deepEqual( copiedInstance.attributes[ 'defaultAttribute1' ]!.array, defaultAttribute1.array, 'attribute was copied' );
			assert.deepEqual( copiedInstance.attributes[ 'defaultAttribute2' ]!.array, defaultAttribute2.array, 'attribute was copied' );

			assert.equal( copiedInstance.groups[ 0 ]!.start, 0, 'group was copied' );
			assert.equal( copiedInstance.groups[ 0 ]!.count, 10, 'group was copied' );
			assert.equal( copiedInstance.groups[ 0 ]!.materialIndex, instanceMock1, 'group was copied' );

			assert.equal( copiedInstance.groups[ 1 ]!.start, 10, 'group was copied' );
			assert.equal( copiedInstance.groups[ 1 ]!.count, 5, 'group was copied' );
			assert.equal( copiedInstance.groups[ 1 ]!.materialIndex, instanceMock2, 'group was copied' );

		} );

	} );

} );

QUnit.done();
