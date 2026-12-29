// Ported to the Typelith subset from three.js r186, src/core/BufferGeometry.js. MIT, see LICENSE.
import { Vector3 } from '../math/Vector3.js';
import type { Vector2 } from '../math/Vector2.js';
import { Box3 } from '../math/Box3.js';
import { EventDispatcher, ThreeEvent } from './EventDispatcher.js';
import { BufferAttribute, Float32BufferAttribute, Uint16BufferAttribute, Uint32BufferAttribute, typedArrayName, newTypedArrayLike } from './BufferAttribute.js';
import type { BufferAttributeJSON } from './BufferAttribute.js';
import { Sphere } from '../math/Sphere.js';
import type { SphereJSON } from '../math/Sphere.js';
import { Object3D } from './Object3D.js';
import { Matrix4 } from '../math/Matrix4.js';
import { Matrix3 } from '../math/Matrix3.js';
import type { Quaternion } from '../math/Quaternion.js';
import { generateUUID } from '../math/MathUtils.js';
import { arrayNeedsUint32, warn, error } from '../utils.js';
import type { TypedArray } from '../utils.js';

let _id = 0;

const _m1 = /*@__PURE__*/ new Matrix4();
const _obj = /*@__PURE__*/ new Object3D();
const _offset = /*@__PURE__*/ new Vector3();
const _box = /*@__PURE__*/ new Box3();
const _boxMorphTargets = /*@__PURE__*/ new Box3();
const _vector = /*@__PURE__*/ new Vector3();

export interface GeometryGroup {
	start: number;
	count: number;
	materialIndex: number;
}

export interface DrawRange {
	start: number;
	count: number;
}

export interface BufferGeometryJSONIndex {
	type: string;
	array: number[];
}

export interface BufferGeometryJSONData {
	attributes: Record<string, BufferAttributeJSON>;
	index?: BufferGeometryJSONIndex;
	morphAttributes?: Record<string, BufferAttributeJSON[]>;
	morphTargetsRelative?: boolean;
	groups?: GeometryGroup[];
	boundingSphere?: SphereJSON;
}

export interface BufferGeometryJSONMetadata {
	version: number;
	type: string;
	generator: string;
}

export interface BufferGeometryJSON {
	metadata?: BufferGeometryJSONMetadata;
	uuid: string;
	type: string;
	name: string;
	data: BufferGeometryJSONData;
}

function convertBufferAttribute( attribute: BufferAttribute, indices: TypedArray ): BufferAttribute {

	const array = attribute.array;
	const itemSize = attribute.itemSize;
	const normalized = attribute.normalized;

	const array2 = newTypedArrayLike( array, indices.length * itemSize );

	let index = 0, index2 = 0;

	for ( let i = 0, l = indices.length; i < l; i ++ ) {

		index = indices[ i ]! * itemSize;

		for ( let j = 0; j < itemSize; j ++ ) {

			array2[ index2 ++ ] = array[ index ++ ]!;

		}

	}

	return new BufferAttribute( array2, itemSize, normalized );

}

class BufferGeometry extends EventDispatcher {

	readonly id: number;
	uuid: string = generateUUID();
	name: string = '';
	type: string = 'BufferGeometry';
	index: BufferAttribute | null = null;
	indirect: unknown = null;
	indirectOffset: number = 0;
	attributes: Record<string, BufferAttribute> = {};
	morphAttributes: Record<string, BufferAttribute[]> = {};
	morphTargetsRelative: boolean = false;
	groups: GeometryGroup[] = [];
	boundingBox: Box3 | null = null;
	boundingSphere: Sphere | null = null;
	drawRange: DrawRange = { start: 0, count: Infinity };
	userData: Map<string, unknown> = new Map();
	_transformed: boolean = false;

	constructor() {

		super();

		this.id = _id ++;

	}

	get isBufferGeometry(): boolean { return true; }

	getIndex(): BufferAttribute | null {

		return this.index;

	}

	setIndex( index: BufferAttribute | number[] | null ): BufferGeometry {

		if ( Array.isArray( index ) ) {

			if ( arrayNeedsUint32( index ) ) {

				this.index = new Uint32BufferAttribute( index, 1 );

			} else {

				this.index = new Uint16BufferAttribute( index, 1 );

			}

		} else {

			this.index = index;

		}

		return this;

	}

	setIndirect( indirect: unknown, indirectOffset: number = 0 ): BufferGeometry {

		this.indirect = indirect;
		this.indirectOffset = indirectOffset;

		return this;

	}

	getIndirect(): unknown {

		return this.indirect;

	}

	getAttribute( name: string ): BufferAttribute | undefined {

		return this.attributes[ name ];

	}

	setAttribute( name: string, attribute: BufferAttribute ): BufferGeometry {

		this.attributes[ name ] = attribute;

		return this;

	}

	deleteAttribute( name: string ): BufferGeometry {

		delete this.attributes[ name ];

		return this;

	}

	hasAttribute( name: string ): boolean {

		return this.attributes[ name ] !== undefined;

	}

	addGroup( start: number, count: number, materialIndex: number = 0 ): void {

		this.groups.push( {

			start: start,
			count: count,
			materialIndex: materialIndex

		} );

	}

	clearGroups(): void {

		this.groups = [];

	}

	setDrawRange( start: number, count: number ): void {

		this.drawRange.start = start;
		this.drawRange.count = count;

	}

	applyMatrix4( matrix: Matrix4 ): BufferGeometry {

		const position = this.attributes.position;

		if ( position !== undefined ) {

			position.applyMatrix4( matrix );

			position.needsUpdate = true;

		}

		const normal = this.attributes.normal;

		if ( normal !== undefined ) {

			const normalMatrix = new Matrix3().getNormalMatrix( matrix );

			normal.applyNormalMatrix( normalMatrix );

			normal.needsUpdate = true;

		}

		const tangent = this.attributes.tangent;

		if ( tangent !== undefined ) {

			tangent.transformDirection( matrix );

			tangent.needsUpdate = true;

		}

		if ( this.boundingBox !== null ) {

			this.computeBoundingBox();

		}

		if ( this.boundingSphere !== null ) {

			this.computeBoundingSphere();

		}

		this._transformed = true;

		return this;

	}

	applyQuaternion( q: Quaternion ): BufferGeometry {

		_m1.makeRotationFromQuaternion( q );

		this.applyMatrix4( _m1 );

		return this;

	}

	rotateX( angle: number ): BufferGeometry {

		// rotate geometry around world x-axis

		_m1.makeRotationX( angle );

		this.applyMatrix4( _m1 );

		return this;

	}

	rotateY( angle: number ): BufferGeometry {

		// rotate geometry around world y-axis

		_m1.makeRotationY( angle );

		this.applyMatrix4( _m1 );

		return this;

	}

	rotateZ( angle: number ): BufferGeometry {

		// rotate geometry around world z-axis

		_m1.makeRotationZ( angle );

		this.applyMatrix4( _m1 );

		return this;

	}

	translate( x: number, y: number, z: number ): BufferGeometry {

		// translate geometry

		_m1.makeTranslation( x, y, z );

		this.applyMatrix4( _m1 );

		return this;

	}

	scale( x: number, y: number, z: number ): BufferGeometry {

		// scale geometry

		_m1.makeScale( x, y, z );

		this.applyMatrix4( _m1 );

		return this;

	}

	lookAt( vector: Vector3 ): BufferGeometry {

		_obj.lookAt( vector );

		_obj.updateMatrix();

		this.applyMatrix4( _obj.matrix );

		return this;

	}

	center(): BufferGeometry {

		this.computeBoundingBox();

		this.boundingBox!.getCenter( _offset ).negate();

		this.translate( _offset.x, _offset.y, _offset.z );

		return this;

	}

	setFromPoints( points: readonly ( Vector3 | Vector2 )[] ): BufferGeometry {

		const positionAttribute = this.getAttribute( 'position' );

		if ( positionAttribute === undefined ) {

			const position: number[] = [];

			for ( let i = 0, l = points.length; i < l; i ++ ) {

				const point = points[ i ]!;
				position.push( point.x, point.y, point instanceof Vector3 ? point.z : 0 );

			}

			this.setAttribute( 'position', new Float32BufferAttribute( position, 3 ) );

		} else {

			const l = Math.min( points.length, positionAttribute.count ); // make sure data do not exceed buffer size

			for ( let i = 0; i < l; i ++ ) {

				const point = points[ i ]!;
				positionAttribute.setXYZ( i, point.x, point.y, point instanceof Vector3 ? point.z : 0 );

			}

			if ( points.length > positionAttribute.count ) {

				warn( 'BufferGeometry: Buffer size too small for points data. Use .dispose() and create a new geometry.' );

			}

			positionAttribute.needsUpdate = true;

		}

		return this;

	}

	computeBoundingBox(): void {

		if ( this.boundingBox === null ) {

			this.boundingBox = new Box3();

		}

		const boundingBox = this.boundingBox;
		const position = this.attributes.position;
		const morphAttributesPosition = this.morphAttributes.position;

		if ( position !== undefined ) {

			boundingBox.setFromBufferAttribute( position );

			// process morph attributes if present

			if ( morphAttributesPosition ) {

				for ( let i = 0, il = morphAttributesPosition.length; i < il; i ++ ) {

					const morphAttribute = morphAttributesPosition[ i ]!;
					_box.setFromBufferAttribute( morphAttribute );

					if ( this.morphTargetsRelative ) {

						_vector.addVectors( boundingBox.min, _box.min );
						boundingBox.expandByPoint( _vector );

						_vector.addVectors( boundingBox.max, _box.max );
						boundingBox.expandByPoint( _vector );

					} else {

						boundingBox.expandByPoint( _box.min );
						boundingBox.expandByPoint( _box.max );

					}

				}

			}

		} else {

			boundingBox.makeEmpty();

		}

		if ( isNaN( boundingBox.min.x ) || isNaN( boundingBox.min.y ) || isNaN( boundingBox.min.z ) ) {

			error( 'BufferGeometry.computeBoundingBox(): Computed min/max have NaN values. The "position" attribute is likely to have NaN values.' );

		}

	}

	computeBoundingSphere(): void {

		if ( this.boundingSphere === null ) {

			this.boundingSphere = new Sphere();

		}

		const boundingSphere = this.boundingSphere;
		const position = this.attributes.position;
		const morphAttributesPosition = this.morphAttributes.position;

		if ( position ) {

			// first, find the center of the bounding sphere

			const center = boundingSphere.center;

			_box.setFromBufferAttribute( position );

			// process morph attributes if present

			if ( morphAttributesPosition ) {

				for ( let i = 0, il = morphAttributesPosition.length; i < il; i ++ ) {

					const morphAttribute = morphAttributesPosition[ i ]!;
					_boxMorphTargets.setFromBufferAttribute( morphAttribute );

					if ( this.morphTargetsRelative ) {

						_vector.addVectors( _box.min, _boxMorphTargets.min );
						_box.expandByPoint( _vector );

						_vector.addVectors( _box.max, _boxMorphTargets.max );
						_box.expandByPoint( _vector );

					} else {

						_box.expandByPoint( _boxMorphTargets.min );
						_box.expandByPoint( _boxMorphTargets.max );

					}

				}

			}

			_box.getCenter( center );

			// second, try to find a boundingSphere with a radius smaller than the
			// boundingSphere of the boundingBox: sqrt(3) smaller in the best case

			let maxRadiusSq = 0;

			for ( let i = 0, il = position.count; i < il; i ++ ) {

				_vector.fromBufferAttribute( position, i );

				maxRadiusSq = Math.max( maxRadiusSq, center.distanceToSquared( _vector ) );

			}

			// process morph attributes if present

			if ( morphAttributesPosition ) {

				for ( let i = 0, il = morphAttributesPosition.length; i < il; i ++ ) {

					const morphAttribute = morphAttributesPosition[ i ]!;
					const morphTargetsRelative = this.morphTargetsRelative;

					for ( let j = 0, jl = morphAttribute.count; j < jl; j ++ ) {

						_vector.fromBufferAttribute( morphAttribute, j );

						if ( morphTargetsRelative ) {

							_offset.fromBufferAttribute( position, j );
							_vector.add( _offset );

						}

						maxRadiusSq = Math.max( maxRadiusSq, center.distanceToSquared( _vector ) );

					}

				}

			}

			boundingSphere.radius = Math.sqrt( maxRadiusSq );

			if ( isNaN( boundingSphere.radius ) ) {

				error( 'BufferGeometry.computeBoundingSphere(): Computed radius is NaN. The "position" attribute is likely to have NaN values.' );

			}

		}

	}

	computeVertexNormals(): void {

		const index = this.index;
		const positionAttribute = this.getAttribute( 'position' );

		if ( positionAttribute !== undefined ) {

			let normalAttribute = this.getAttribute( 'normal' );

			if ( normalAttribute === undefined || normalAttribute.count !== positionAttribute.count ) {

				normalAttribute = new BufferAttribute( new Float32Array( positionAttribute.count * 3 ), 3 );
				this.setAttribute( 'normal', normalAttribute );

			} else {

				// reset existing normals to zero

				for ( let i = 0, il = normalAttribute.count; i < il; i ++ ) {

					normalAttribute.setXYZ( i, 0, 0, 0 );

				}

			}

			const pA = new Vector3(), pB = new Vector3(), pC = new Vector3();
			const nA = new Vector3(), nB = new Vector3(), nC = new Vector3();
			const cb = new Vector3(), ab = new Vector3();

			// indexed elements

			if ( index ) {

				for ( let i = 0, il = index.count; i < il; i += 3 ) {

					const vA = index.getX( i + 0 );
					const vB = index.getX( i + 1 );
					const vC = index.getX( i + 2 );

					pA.fromBufferAttribute( positionAttribute, vA );
					pB.fromBufferAttribute( positionAttribute, vB );
					pC.fromBufferAttribute( positionAttribute, vC );

					cb.subVectors( pC, pB );
					ab.subVectors( pA, pB );
					cb.cross( ab );

					nA.fromBufferAttribute( normalAttribute, vA );
					nB.fromBufferAttribute( normalAttribute, vB );
					nC.fromBufferAttribute( normalAttribute, vC );

					nA.add( cb );
					nB.add( cb );
					nC.add( cb );

					normalAttribute.setXYZ( vA, nA.x, nA.y, nA.z );
					normalAttribute.setXYZ( vB, nB.x, nB.y, nB.z );
					normalAttribute.setXYZ( vC, nC.x, nC.y, nC.z );

				}

			} else {

				// non-indexed elements (unconnected triangle soup)

				for ( let i = 0, il = positionAttribute.count; i < il; i += 3 ) {

					pA.fromBufferAttribute( positionAttribute, i + 0 );
					pB.fromBufferAttribute( positionAttribute, i + 1 );
					pC.fromBufferAttribute( positionAttribute, i + 2 );

					cb.subVectors( pC, pB );
					ab.subVectors( pA, pB );
					cb.cross( ab );

					normalAttribute.setXYZ( i + 0, cb.x, cb.y, cb.z );
					normalAttribute.setXYZ( i + 1, cb.x, cb.y, cb.z );
					normalAttribute.setXYZ( i + 2, cb.x, cb.y, cb.z );

				}

			}

			this.normalizeNormals();

			normalAttribute.needsUpdate = true;

		}

	}

	normalizeNormals(): void {

		const normals = this.attributes.normal!;

		for ( let i = 0, il = normals.count; i < il; i ++ ) {

			_vector.fromBufferAttribute( normals, i );

			_vector.normalize();

			normals.setXYZ( i, _vector.x, _vector.y, _vector.z );

		}

	}

	toNonIndexed(): BufferGeometry {

		if ( this.index === null ) {

			warn( 'BufferGeometry.toNonIndexed(): BufferGeometry is already non-indexed.' );
			return this;

		}

		const geometry2 = new BufferGeometry();

		const indices = this.index.array;
		const attributes = this.attributes;

		// attributes

		for ( const name in attributes ) {

			const attribute = attributes[ name ]!;

			const newAttribute = convertBufferAttribute( attribute, indices );

			geometry2.setAttribute( name, newAttribute );

		}

		// morph attributes

		const morphAttributes = this.morphAttributes;

		for ( const name in morphAttributes ) {

			const morphArray: BufferAttribute[] = [];
			const morphAttribute = morphAttributes[ name ]!; // morphAttribute: array of Float32BufferAttributes

			for ( let i = 0, il = morphAttribute.length; i < il; i ++ ) {

				const attribute = morphAttribute[ i ]!;

				const newAttribute = convertBufferAttribute( attribute, indices );

				morphArray.push( newAttribute );

			}

			geometry2.morphAttributes[ name ] = morphArray;

		}

		geometry2.morphTargetsRelative = this.morphTargetsRelative;

		// groups

		const groups = this.groups;

		for ( let i = 0, l = groups.length; i < l; i ++ ) {

			const group = groups[ i ]!;
			geometry2.addGroup( group.start, group.count, group.materialIndex );

		}

		return geometry2;

	}

	toJSON(): BufferGeometryJSON {

		const data: BufferGeometryJSON = {
			metadata: {
				version: 4.7,
				type: 'BufferGeometry',
				generator: 'BufferGeometry.toJSON'
			},
			uuid: this.uuid,
			type: this.type,
			name: this.name,
			data: { attributes: {} }
		};

		// for simplicity the code assumes attributes are not shared across geometries, see #15811

		const index = this.index;

		if ( index !== null ) {

			data.data.index = {
				type: typedArrayName( index.array ),
				array: Array.from( index.array )
			};

		}

		const attributes = this.attributes;

		for ( const key in attributes ) {

			const attribute = attributes[ key ]!;

			data.data.attributes[ key ] = attribute.toJSON();

		}

		const morphAttributes: Record<string, BufferAttributeJSON[]> = {};
		let hasMorphAttributes = false;

		for ( const key in this.morphAttributes ) {

			const attributeArray = this.morphAttributes[ key ]!;

			const array: BufferAttributeJSON[] = [];

			for ( let i = 0, il = attributeArray.length; i < il; i ++ ) {

				const attribute = attributeArray[ i ]!;

				array.push( attribute.toJSON() );

			}

			if ( array.length > 0 ) {

				morphAttributes[ key ] = array;

				hasMorphAttributes = true;

			}

		}

		if ( hasMorphAttributes ) {

			data.data.morphAttributes = morphAttributes;
			data.data.morphTargetsRelative = this.morphTargetsRelative;

		}

		const groups = this.groups;

		if ( groups.length > 0 ) {

			const copy: GeometryGroup[] = [];
			for ( const g of groups ) copy.push( { start: g.start, count: g.count, materialIndex: g.materialIndex } );
			data.data.groups = copy;

		}

		const boundingSphere = this.boundingSphere;

		if ( boundingSphere !== null ) {

			data.data.boundingSphere = boundingSphere.toJSON();

		}

		return data;

	}

	clone(): BufferGeometry {

		return new BufferGeometry().copy( this );

	}

	copy( source: BufferGeometry ): BufferGeometry {

		// reset

		this.index = null;
		this.attributes = {};
		this.morphAttributes = {};
		this.groups = [];
		this.boundingBox = null;
		this.boundingSphere = null;

		// name

		this.name = source.name;

		// index

		const index = source.index;

		if ( index !== null ) {

			this.setIndex( index.clone() );

		}

		// attributes

		const attributes = source.attributes;

		for ( const name in attributes ) {

			const attribute = attributes[ name ]!;
			this.setAttribute( name, attribute.clone() );

		}

		// morph attributes

		const morphAttributes = source.morphAttributes;

		for ( const name in morphAttributes ) {

			const array: BufferAttribute[] = [];
			const morphAttribute = morphAttributes[ name ]!; // morphAttribute: array of Float32BufferAttributes

			for ( let i = 0, l = morphAttribute.length; i < l; i ++ ) {

				array.push( morphAttribute[ i ]!.clone() );

			}

			this.morphAttributes[ name ] = array;

		}

		this.morphTargetsRelative = source.morphTargetsRelative;

		// groups

		const groups = source.groups;

		for ( let i = 0, l = groups.length; i < l; i ++ ) {

			const group = groups[ i ]!;
			this.addGroup( group.start, group.count, group.materialIndex );

		}

		// bounding box

		const boundingBox = source.boundingBox;

		if ( boundingBox !== null ) {

			this.boundingBox = boundingBox.clone();

		}

		// bounding sphere

		const boundingSphere = source.boundingSphere;

		if ( boundingSphere !== null ) {

			this.boundingSphere = boundingSphere.clone();

		}

		// draw range

		this.drawRange.start = source.drawRange.start;
		this.drawRange.count = source.drawRange.count;

		// user data

		this.userData = source.userData;

		// transformed flag

		this._transformed = source._transformed;

		return this;

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

}

export { BufferGeometry };
