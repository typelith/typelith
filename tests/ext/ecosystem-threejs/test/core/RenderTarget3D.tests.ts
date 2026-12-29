// Ported to the Typelith subset from three.js r186, test/unit/src/core/RenderTarget3D.tests.js. MIT, see LICENSE.
import { QUnit } from '../qunit.js';
import type { Assert } from '../qunit.js';
import { RenderTarget3D } from '../../src/core/RenderTarget3D.js';
import type { Data3DTexture } from '../../src/textures/Data3DTexture.js';

import { EventDispatcher } from '../../src/core/EventDispatcher.js';
import { NearestFilter, RepeatWrapping } from '../../src/constants.js';

QUnit.module( 'Core', () => {

	QUnit.module( 'RenderTarget3D', () => {

		// INHERITANCE
		QUnit.test( 'Extending', ( assert: Assert ) => {

			const object = new RenderTarget3D();
			assert.strictEqual(
				object instanceof EventDispatcher, true,
				'RenderTarget3D extends from EventDispatcher'
			);

			const options = new RenderTarget3D( 1, 1, 1, { magFilter: NearestFilter, wrapR: RepeatWrapping } );
			assert.ok( options.width === 1 && options.height === 1 && options.depth === 1 && options.texture.magFilter === NearestFilter && ( options.texture as Data3DTexture ).wrapR === RepeatWrapping, 'Can instantiate a RenderTarget3D with texture options.' );

		} );

	} );

} );

QUnit.done();
