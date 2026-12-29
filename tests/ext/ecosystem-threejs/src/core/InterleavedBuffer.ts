// Ported to the Typelith subset from three.js r186, src/core/InterleavedBuffer.js. MIT, see LICENSE.
import type { TypedArray } from '../utils.js';
import { cloneTypedArray } from './BufferAttribute.js';
import type { UpdateRange } from './BufferAttribute.js';
import { generateUUID } from '../math/MathUtils.js';
import { StaticDrawUsage } from '../constants.js';

class InterleavedBuffer {

	array: TypedArray;
	stride: number;
	count: number;
	usage: number = StaticDrawUsage;
	updateRanges: UpdateRange[] = [];
	version: number = 0;
	uuid: string = generateUUID();
	onUploadCallback: () => void = () => {};

	constructor( array?: TypedArray, stride: number = 0 ) {

		this.array = array !== undefined ? array : new Float32Array( 0 );
		this.stride = stride;
		this.count = array !== undefined ? array.length / stride : 0;

	}

	get isInterleavedBuffer(): boolean { return true; }

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		if ( value === true ) this.version ++;

	}

	setUsage( value: number ): InterleavedBuffer {

		this.usage = value;

		return this;

	}

	addUpdateRange( start: number, count: number ): void {

		this.updateRanges.push( { start, count } );

	}

	clearUpdateRanges(): void {

		this.updateRanges.length = 0;

	}

	copy( source: InterleavedBuffer ): InterleavedBuffer {

		this.array = cloneTypedArray( source.array );
		this.count = source.count;
		this.stride = source.stride;
		this.usage = source.usage;

		return this;

	}

	copyAt( index1: number, interleavedBuffer: InterleavedBuffer, index2: number ): InterleavedBuffer {

		index1 *= this.stride;
		index2 *= interleavedBuffer.stride;

		for ( let i = 0, l = this.stride; i < l; i ++ ) {

			this.array[ index1 + i ] = interleavedBuffer.array[ index2 + i ]!;

		}

		return this;

	}

	set( value: TypedArray | number[], offset: number = 0 ): InterleavedBuffer {

		this.array.set( value, offset );

		return this;

	}

	onUpload( callback: () => void ): InterleavedBuffer {

		this.onUploadCallback = callback;

		return this;

	}

}

export { InterleavedBuffer };
