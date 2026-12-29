// Ported to the Typelith subset from three.js r186, test/unit/src/core/EventDispatcher.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { EventDispatcher, ThreeEvent } from '../../src/core/EventDispatcher.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'EventDispatcher', () => {

		// INSTANCING
		QUnit.test( 'Instancing', ( assert: Assert ) => {

			const object = new EventDispatcher();
			assert.ok( object, 'Can instantiate an EventDispatcher.' );

		} );

		// PUBLIC
		QUnit.test( 'addEventListener', ( assert: Assert ) => {

			const eventDispatcher = new EventDispatcher();

			const listener = function () {};
			eventDispatcher.addEventListener( 'anyType', listener );

			assert.ok( eventDispatcher._listeners!.get( 'anyType' )!.length === 1, 'listener with unknown type was added' );
			assert.ok( eventDispatcher._listeners!.get( 'anyType' )![ 0 ] === listener, 'listener with unknown type was added' );

			eventDispatcher.addEventListener( 'anyType', listener );

			assert.ok( eventDispatcher._listeners!.get( 'anyType' )!.length === 1, 'can\'t add one listener twice to same type' );
			assert.ok( eventDispatcher._listeners!.get( 'anyType' )![ 0 ] === listener, 'listener is still there' );

		} );

		QUnit.test( 'hasEventListener', ( assert: Assert ) => {

			const eventDispatcher = new EventDispatcher();

			const listener = function () {};
			eventDispatcher.addEventListener( 'anyType', listener );

			assert.ok( eventDispatcher.hasEventListener( 'anyType', listener ), 'listener was found' );
			assert.ok( ! eventDispatcher.hasEventListener( 'anotherType', listener ), 'listener was not found which is good' );

		} );

		QUnit.test( 'removeEventListener', ( assert: Assert ) => {

			const eventDispatcher = new EventDispatcher();

			const listener = function () {};

			assert.ok( eventDispatcher._listeners === undefined, 'there are no listeners by default' );

			eventDispatcher.addEventListener( 'anyType', listener );
			assert.ok( eventDispatcher._listeners!.size === 1 &&
				eventDispatcher._listeners!.get( 'anyType' )!.length === 1, 'if a listener was added, there is a new key' );

			eventDispatcher.removeEventListener( 'anyType', listener );
			assert.ok( eventDispatcher._listeners!.get( 'anyType' )!.length === 0, 'listener was deleted' );

			eventDispatcher.removeEventListener( 'unknownType', listener );
			assert.ok( eventDispatcher._listeners!.get( 'unknownType' ) === undefined, 'unknown types will be ignored' );

			eventDispatcher.removeEventListener( 'anyType', function () {} );
			assert.ok( eventDispatcher._listeners!.get( 'anyType' )!.length === 0, 'undefined listeners are ignored' );

		} );

		QUnit.test( 'dispatchEvent', ( assert: Assert ) => {

			const eventDispatcher = new EventDispatcher();

			let callCount = 0;
			const listener = function () {

				callCount ++;

			};

			eventDispatcher.addEventListener( 'anyType', listener );
			assert.ok( callCount === 0, 'no event, no call' );

			eventDispatcher.dispatchEvent( new ThreeEvent( 'anyType' ) );
			assert.ok( callCount === 1, 'one event, one call' );

			eventDispatcher.dispatchEvent( new ThreeEvent( 'anyType' ) );
			assert.ok( callCount === 2, 'two events, two calls' );

		} );

	} );

} );

QUnit.done();
