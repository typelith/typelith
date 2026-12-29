// Ported to the Typelith subset from three.js r186, src/core/InterleavedBufferAttribute.js. MIT, see LICENSE.
import { denormalize, normalize } from '../math/MathUtils.js';
import { InterleavedBuffer } from './InterleavedBuffer.js';
import type { TypedArray } from '../utils.js';

class InterleavedBufferAttribute {

	name: string = '';
	data: InterleavedBuffer;
	itemSize: number;
	offset: number;
	normalized: boolean;

	constructor( interleavedBuffer: InterleavedBuffer = new InterleavedBuffer(), itemSize: number = 0, offset: number = 0, normalized: boolean = false ) {

		this.data = interleavedBuffer;
		this.itemSize = itemSize;
		this.offset = offset;
		this.normalized = normalized;

	}

	get isInterleavedBufferAttribute(): boolean { return true; }

	get count(): number {

		return this.data.count;

	}

	get array(): TypedArray {

		return this.data.array;

	}

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		this.data.needsUpdate = value;

	}

	getComponent( index: number, component: number ): number {

		let value = this.array[ index * this.data.stride + this.offset + component ]!;

		if ( this.normalized ) value = denormalize( value, this.array );

		return value;

	}

	setComponent( index: number, component: number, value: number ): InterleavedBufferAttribute {

		if ( this.normalized ) value = normalize( value, this.array );

		this.data.array[ index * this.data.stride + this.offset + component ] = value;

		return this;

	}

	setX( index: number, x: number ): InterleavedBufferAttribute {

		if ( this.normalized ) x = normalize( x, this.array );

		this.data.array[ index * this.data.stride + this.offset ] = x;

		return this;

	}

	setY( index: number, y: number ): InterleavedBufferAttribute {

		if ( this.normalized ) y = normalize( y, this.array );

		this.data.array[ index * this.data.stride + this.offset + 1 ] = y;

		return this;

	}

	setZ( index: number, z: number ): InterleavedBufferAttribute {

		if ( this.normalized ) z = normalize( z, this.array );

		this.data.array[ index * this.data.stride + this.offset + 2 ] = z;

		return this;

	}

	setW( index: number, w: number ): InterleavedBufferAttribute {

		if ( this.normalized ) w = normalize( w, this.array );

		this.data.array[ index * this.data.stride + this.offset + 3 ] = w;

		return this;

	}

	getX( index: number ): number {

		let x = this.data.array[ index * this.data.stride + this.offset ]!;

		if ( this.normalized ) x = denormalize( x, this.array );

		return x;

	}

	getY( index: number ): number {

		let y = this.data.array[ index * this.data.stride + this.offset + 1 ]!;

		if ( this.normalized ) y = denormalize( y, this.array );

		return y;

	}

	getZ( index: number ): number {

		let z = this.data.array[ index * this.data.stride + this.offset + 2 ]!;

		if ( this.normalized ) z = denormalize( z, this.array );

		return z;

	}

	getW( index: number ): number {

		let w = this.data.array[ index * this.data.stride + this.offset + 3 ]!;

		if ( this.normalized ) w = denormalize( w, this.array );

		return w;

	}

	setXY( index: number, x: number, y: number ): InterleavedBufferAttribute {

		index = index * this.data.stride + this.offset;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );

		}

		this.data.array[ index + 0 ] = x;
		this.data.array[ index + 1 ] = y;

		return this;

	}

	setXYZ( index: number, x: number, y: number, z: number ): InterleavedBufferAttribute {

		index = index * this.data.stride + this.offset;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );
			z = normalize( z, this.array );

		}

		this.data.array[ index + 0 ] = x;
		this.data.array[ index + 1 ] = y;
		this.data.array[ index + 2 ] = z;

		return this;

	}

	setXYZW( index: number, x: number, y: number, z: number, w: number ): InterleavedBufferAttribute {

		index = index * this.data.stride + this.offset;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );
			z = normalize( z, this.array );
			w = normalize( w, this.array );

		}

		this.data.array[ index + 0 ] = x;
		this.data.array[ index + 1 ] = y;
		this.data.array[ index + 2 ] = z;
		this.data.array[ index + 3 ] = w;

		return this;

	}

}

export { InterleavedBufferAttribute };
