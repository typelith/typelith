// Ported to the Typelith subset from three.js r186, src/textures/TextureSource.js. MIT, see LICENSE.
import { generateUUID } from '../math/MathUtils.js';
import type { Vector3 } from '../math/Vector3.js';
import type { TypedArray } from '../utils.js';

export interface TextureImage {
	width: number;
	height: number;
	depth?: number;
	data?: TypedArray | null;
}

let _sourceId = 0;

class TextureSource {

	readonly id: number;
	uuid: string = generateUUID();
	data: TextureImage | null;
	dataReady: boolean = true;
	version: number = 0;

	constructor( data: TextureImage | null = null ) {

		this.id = _sourceId ++;
		this.data = data;

	}

	get isTextureSource(): boolean { return true; }

	getSize( target: Vector3 ): Vector3 {

		const data = this.data;

		if ( data !== null ) {

			target.set( data.width, data.height, data.depth || 0 );

		} else {

			target.set( 0, 0, 0 );

		}

		return target;

	}

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		if ( value === true ) this.version ++;

	}

}

export { TextureSource };
