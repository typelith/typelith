// Ported to the Typelith subset from three.js r186, src/textures/Data3DTexture.js. MIT, see LICENSE.
import { Texture } from './Texture.js';
import { ClampToEdgeWrapping, NearestFilter } from '../constants.js';
import type { TypedArray } from '../utils.js';

class Data3DTexture extends Texture {

	wrapR: number = ClampToEdgeWrapping;

	constructor( data: TypedArray | null = null, width: number = 1, height: number = 1, depth: number = 1 ) {

		// We're going to add .setXXX() methods for setting properties later.
		// Users can still set in Data3DTexture directly.
		//
		//	const texture = new THREE.Data3DTexture( data, width, height, depth );
		// 	texture.anisotropy = 16;
		//
		// See #14839

		super( null );

		this.image = { data, width, height, depth };

		this.magFilter = NearestFilter;
		this.minFilter = NearestFilter;

		this.generateMipmaps = false;
		this.flipY = false;
		this.unpackAlignment = 1;

	}

	override get isData3DTexture(): boolean { return true; }

	override _setWrapR( value: number ): void {

		this.wrapR = value;

	}

	override copy( source: Data3DTexture ): Data3DTexture {

		super.copy( source );

		this.wrapR = source.wrapR;

		return this;

	}

	override clone(): Data3DTexture {

		return new Data3DTexture().copy( this );

	}

}

export { Data3DTexture };
