// Ported to the Typelith subset from three.js r186, src/core/InstancedInterleavedBuffer.js. MIT, see LICENSE.
import { InterleavedBuffer } from './InterleavedBuffer.js';
import type { TypedArray } from '../utils.js';

class InstancedInterleavedBuffer extends InterleavedBuffer {

	meshPerAttribute: number;

	constructor( array?: TypedArray, stride: number = 0, meshPerAttribute: number = 1 ) {

		super( array, stride );

		this.meshPerAttribute = meshPerAttribute;

	}

	get isInstancedInterleavedBuffer(): boolean { return true; }

	override copy( source: InstancedInterleavedBuffer ): InstancedInterleavedBuffer {

		super.copy( source );

		this.meshPerAttribute = source.meshPerAttribute;

		return this;

	}

}

export { InstancedInterleavedBuffer };
