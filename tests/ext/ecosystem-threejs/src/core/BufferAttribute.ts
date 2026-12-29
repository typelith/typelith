// Ported to the Typelith subset from three.js r186, src/core/BufferAttribute.js. MIT, see LICENSE.
import { Vector3 } from '../math/Vector3.js';
import { Vector2 } from '../math/Vector2.js';
import type { Matrix3 } from '../math/Matrix3.js';
import type { Matrix4 } from '../math/Matrix4.js';
import { denormalize, normalize } from '../math/MathUtils.js';
import { StaticDrawUsage, FloatType } from '../constants.js';
import { fromHalfFloat, toHalfFloat } from '../extras/DataUtils.js';
import { EventDispatcher, ThreeEvent } from './EventDispatcher.js';
import type { TypedArray } from '../utils.js';

export function cloneTypedArray( a: TypedArray ): TypedArray {

	if ( a instanceof Float32Array ) return new Float32Array( a );
	if ( a instanceof Float64Array ) return new Float64Array( a );
	if ( a instanceof Uint32Array ) return new Uint32Array( a );
	if ( a instanceof Uint16Array ) return new Uint16Array( a );
	if ( a instanceof Uint8Array ) return new Uint8Array( a );
	if ( a instanceof Uint8ClampedArray ) return new Uint8ClampedArray( a );
	if ( a instanceof Int32Array ) return new Int32Array( a );
	if ( a instanceof Int16Array ) return new Int16Array( a );
	return new Int8Array( a );

}

export function newTypedArrayLike( a: TypedArray, length: number ): TypedArray {

	if ( a instanceof Float32Array ) return new Float32Array( length );
	if ( a instanceof Float64Array ) return new Float64Array( length );
	if ( a instanceof Uint32Array ) return new Uint32Array( length );
	if ( a instanceof Uint16Array ) return new Uint16Array( length );
	if ( a instanceof Uint8Array ) return new Uint8Array( length );
	if ( a instanceof Uint8ClampedArray ) return new Uint8ClampedArray( length );
	if ( a instanceof Int32Array ) return new Int32Array( length );
	if ( a instanceof Int16Array ) return new Int16Array( length );
	return new Int8Array( length );

}

export function typedArrayName( a: TypedArray ): string {

	if ( a instanceof Float32Array ) return 'Float32Array';
	if ( a instanceof Float64Array ) return 'Float64Array';
	if ( a instanceof Uint32Array ) return 'Uint32Array';
	if ( a instanceof Uint16Array ) return 'Uint16Array';
	if ( a instanceof Uint8Array ) return 'Uint8Array';
	if ( a instanceof Uint8ClampedArray ) return 'Uint8ClampedArray';
	if ( a instanceof Int32Array ) return 'Int32Array';
	if ( a instanceof Int16Array ) return 'Int16Array';
	return 'Int8Array';

}

export interface UpdateRange {
	start: number;
	count: number;
}

export interface BufferAttributeJSON {
	itemSize: number;
	type: string;
	array: number[];
	normalized: boolean;
	name: string;
	usage: number;
	gpuType: number;
}

const _vector = /*@__PURE__*/ new Vector3();
const _vector2 = /*@__PURE__*/ new Vector2();

let _id = 0;

class BufferAttribute extends EventDispatcher {

	readonly id: number;
	name: string = '';
	array: TypedArray;
	itemSize: number;
	count: number;
	normalized: boolean;
	usage: number = StaticDrawUsage;
	updateRanges: UpdateRange[] = [];
	gpuType: number = FloatType;
	version: number = 0;
	onUploadCallback: () => void = () => {};

	constructor( array?: TypedArray | number[], itemSize: number = 0, normalized: boolean = false ) {

		super();

		if ( Array.isArray( array ) ) {

			throw new TypeError( 'THREE.BufferAttribute: array should be a Typed Array.' );

		}

		this.id = _id ++;
		this.array = array !== undefined ? array : new Float32Array( 0 );
		this.itemSize = itemSize;
		this.count = array !== undefined ? array.length / itemSize : 0;
		this.normalized = normalized;

	}

	get isBufferAttribute(): boolean { return true; }

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		if ( value === true ) this.version ++;

	}

	setUsage( value: number ): BufferAttribute {

		this.usage = value;

		return this;

	}

	addUpdateRange( start: number, count: number ): void {

		this.updateRanges.push( { start, count } );

	}

	clearUpdateRanges(): void {

		this.updateRanges.length = 0;

	}

	copy( source: BufferAttribute ): BufferAttribute {

		this.name = source.name;
		this.array = cloneTypedArray( source.array );
		this.itemSize = source.itemSize;
		this.count = source.count;
		this.normalized = source.normalized;

		this.usage = source.usage;
		this.gpuType = source.gpuType;

		return this;

	}

	copyAt( index1: number, attribute: BufferAttribute, index2: number ): BufferAttribute {

		index1 *= this.itemSize;
		index2 *= attribute.itemSize;

		for ( let i = 0, l = this.itemSize; i < l; i ++ ) {

			this.array[ index1 + i ] = attribute.array[ index2 + i ]!;

		}

		return this;

	}

	copyArray( array: TypedArray | number[] ): BufferAttribute {

		this.array.set( array );

		return this;

	}

	applyMatrix3( m: Matrix3 ): BufferAttribute {

		if ( this.itemSize === 2 ) {

			for ( let i = 0, l = this.count; i < l; i ++ ) {

				_vector2.fromBufferAttribute( this, i );
				_vector2.applyMatrix3( m );

				this.setXY( i, _vector2.x, _vector2.y );

			}

		} else if ( this.itemSize === 3 ) {

			for ( let i = 0, l = this.count; i < l; i ++ ) {

				_vector.fromBufferAttribute( this, i );
				_vector.applyMatrix3( m );

				this.setXYZ( i, _vector.x, _vector.y, _vector.z );

			}

		}

		return this;

	}

	applyMatrix4( m: Matrix4 ): BufferAttribute {

		for ( let i = 0, l = this.count; i < l; i ++ ) {

			_vector.fromBufferAttribute( this, i );

			_vector.applyMatrix4( m );

			this.setXYZ( i, _vector.x, _vector.y, _vector.z );

		}

		return this;

	}

	applyNormalMatrix( m: Matrix3 ): BufferAttribute {

		for ( let i = 0, l = this.count; i < l; i ++ ) {

			_vector.fromBufferAttribute( this, i );

			_vector.applyNormalMatrix( m );

			this.setXYZ( i, _vector.x, _vector.y, _vector.z );

		}

		return this;

	}

	transformDirection( m: Matrix4 ): BufferAttribute {

		for ( let i = 0, l = this.count; i < l; i ++ ) {

			_vector.fromBufferAttribute( this, i );

			_vector.transformDirection( m );

			this.setXYZ( i, _vector.x, _vector.y, _vector.z );

		}

		return this;

	}

	set( value: TypedArray | number[], offset: number = 0 ): BufferAttribute {

		// Matching BufferAttribute constructor, do not normalize the array.
		this.array.set( value, offset );

		return this;

	}

	getComponent( index: number, component: number ): number {

		let value = this.array[ index * this.itemSize + component ]!;

		if ( this.normalized ) value = denormalize( value, this.array );

		return value;

	}

	setComponent( index: number, component: number, value: number ): BufferAttribute {

		if ( this.normalized ) value = normalize( value, this.array );

		this.array[ index * this.itemSize + component ] = value;

		return this;

	}

	getX( index: number ): number {

		let x = this.array[ index * this.itemSize ]!;

		if ( this.normalized ) x = denormalize( x, this.array );

		return x;

	}

	setX( index: number, x: number ): BufferAttribute {

		if ( this.normalized ) x = normalize( x, this.array );

		this.array[ index * this.itemSize ] = x;

		return this;

	}

	getY( index: number ): number {

		let y = this.array[ index * this.itemSize + 1 ]!;

		if ( this.normalized ) y = denormalize( y, this.array );

		return y;

	}

	setY( index: number, y: number ): BufferAttribute {

		if ( this.normalized ) y = normalize( y, this.array );

		this.array[ index * this.itemSize + 1 ] = y;

		return this;

	}

	getZ( index: number ): number {

		let z = this.array[ index * this.itemSize + 2 ]!;

		if ( this.normalized ) z = denormalize( z, this.array );

		return z;

	}

	setZ( index: number, z: number ): BufferAttribute {

		if ( this.normalized ) z = normalize( z, this.array );

		this.array[ index * this.itemSize + 2 ] = z;

		return this;

	}

	getW( index: number ): number {

		let w = this.array[ index * this.itemSize + 3 ]!;

		if ( this.normalized ) w = denormalize( w, this.array );

		return w;

	}

	setW( index: number, w: number ): BufferAttribute {

		if ( this.normalized ) w = normalize( w, this.array );

		this.array[ index * this.itemSize + 3 ] = w;

		return this;

	}

	setXY( index: number, x: number, y: number ): BufferAttribute {

		index *= this.itemSize;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );

		}

		this.array[ index + 0 ] = x;
		this.array[ index + 1 ] = y;

		return this;

	}

	setXYZ( index: number, x: number, y: number, z: number ): BufferAttribute {

		index *= this.itemSize;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );
			z = normalize( z, this.array );

		}

		this.array[ index + 0 ] = x;
		this.array[ index + 1 ] = y;
		this.array[ index + 2 ] = z;

		return this;

	}

	setXYZW( index: number, x: number, y: number, z: number, w: number ): BufferAttribute {

		index *= this.itemSize;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );
			z = normalize( z, this.array );
			w = normalize( w, this.array );

		}

		this.array[ index + 0 ] = x;
		this.array[ index + 1 ] = y;
		this.array[ index + 2 ] = z;
		this.array[ index + 3 ] = w;

		return this;

	}

	onUpload( callback: () => void ): BufferAttribute {

		this.onUploadCallback = callback;

		return this;

	}

	clone(): BufferAttribute {

		return new BufferAttribute( this.array, this.itemSize ).copy( this );

	}

	toJSON(): BufferAttributeJSON {

		const data: BufferAttributeJSON = {
			itemSize: this.itemSize,
			type: typedArrayName( this.array ),
			array: Array.from( this.array ),
			normalized: this.normalized,
			name: this.name,
			usage: this.usage,
			gpuType: this.gpuType
		};

		return data;

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

}

class Int8BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Int8Array( array ), itemSize, normalized );

	}

}

class Uint8BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Uint8Array( array ), itemSize, normalized );

	}

}

class Uint8ClampedBufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Uint8ClampedArray( array ), itemSize, normalized );

	}

}

class Int16BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Int16Array( array ), itemSize, normalized );

	}

}

class Uint16BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Uint16Array( array ), itemSize, normalized );

	}

}

class Int32BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Int32Array( array ), itemSize, normalized );

	}

}

class Uint32BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Uint32Array( array ), itemSize, normalized );

	}

}

class Float16BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Uint16Array( array ), itemSize, normalized );

	}

	get isFloat16BufferAttribute(): boolean { return true; }

	override getX( index: number ): number {

		let x = fromHalfFloat( this.array[ index * this.itemSize ]! );

		if ( this.normalized ) x = denormalize( x, this.array );

		return x;

	}

	override setX( index: number, x: number ): BufferAttribute {

		if ( this.normalized ) x = normalize( x, this.array );

		this.array[ index * this.itemSize ] = toHalfFloat( x );

		return this;

	}

	override getY( index: number ): number {

		let y = fromHalfFloat( this.array[ index * this.itemSize + 1 ]! );

		if ( this.normalized ) y = denormalize( y, this.array );

		return y;

	}

	override setY( index: number, y: number ): BufferAttribute {

		if ( this.normalized ) y = normalize( y, this.array );

		this.array[ index * this.itemSize + 1 ] = toHalfFloat( y );

		return this;

	}

	override getZ( index: number ): number {

		let z = fromHalfFloat( this.array[ index * this.itemSize + 2 ]! );

		if ( this.normalized ) z = denormalize( z, this.array );

		return z;

	}

	override setZ( index: number, z: number ): BufferAttribute {

		if ( this.normalized ) z = normalize( z, this.array );

		this.array[ index * this.itemSize + 2 ] = toHalfFloat( z );

		return this;

	}

	override getW( index: number ): number {

		let w = fromHalfFloat( this.array[ index * this.itemSize + 3 ]! );

		if ( this.normalized ) w = denormalize( w, this.array );

		return w;

	}

	override setW( index: number, w: number ): BufferAttribute {

		if ( this.normalized ) w = normalize( w, this.array );

		this.array[ index * this.itemSize + 3 ] = toHalfFloat( w );

		return this;

	}

	override setXY( index: number, x: number, y: number ): BufferAttribute {

		index *= this.itemSize;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );

		}

		this.array[ index + 0 ] = toHalfFloat( x );
		this.array[ index + 1 ] = toHalfFloat( y );

		return this;

	}

	override setXYZ( index: number, x: number, y: number, z: number ): BufferAttribute {

		index *= this.itemSize;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );
			z = normalize( z, this.array );

		}

		this.array[ index + 0 ] = toHalfFloat( x );
		this.array[ index + 1 ] = toHalfFloat( y );
		this.array[ index + 2 ] = toHalfFloat( z );

		return this;

	}

	override setXYZW( index: number, x: number, y: number, z: number, w: number ): BufferAttribute {

		index *= this.itemSize;

		if ( this.normalized ) {

			x = normalize( x, this.array );
			y = normalize( y, this.array );
			z = normalize( z, this.array );
			w = normalize( w, this.array );

		}

		this.array[ index + 0 ] = toHalfFloat( x );
		this.array[ index + 1 ] = toHalfFloat( y );
		this.array[ index + 2 ] = toHalfFloat( z );
		this.array[ index + 3 ] = toHalfFloat( w );

		return this;

	}

}

class Float32BufferAttribute extends BufferAttribute {

	constructor( array: TypedArray | number[] = [], itemSize: number = 0, normalized: boolean = false ) {

		super( new Float32Array( array ), itemSize, normalized );

	}

}

//

export {
	Float32BufferAttribute,
	Float16BufferAttribute,
	Uint32BufferAttribute,
	Int32BufferAttribute,
	Uint16BufferAttribute,
	Int16BufferAttribute,
	Uint8ClampedBufferAttribute,
	Uint8BufferAttribute,
	Int8BufferAttribute,
	BufferAttribute
};
