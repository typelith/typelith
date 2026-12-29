// Ported to the Typelith subset from three.js r186, src/core/Object3D.js. MIT, see LICENSE.

import type { Raycaster, Intersection } from "./Raycaster.js";
import type { BufferGeometry, BufferGeometryJSON } from "./BufferGeometry.js";
import { Quaternion } from "../math/Quaternion.js";
import { Vector3 } from "../math/Vector3.js";
import { Matrix4 } from "../math/Matrix4.js";
import { EventDispatcher, ThreeEvent } from "./EventDispatcher.js";
import { Euler } from "../math/Euler.js";
import { Layers } from "./Layers.js";
import { Matrix3 } from "../math/Matrix3.js";
import { generateUUID } from "../math/MathUtils.js";
import { error } from "../utils.js";

let _object3DId = 0;

const _v1 = /*@__PURE__*/ new Vector3();
const _q1 = /*@__PURE__*/ new Quaternion();
const _m1 = /*@__PURE__*/ new Matrix4();
const _target = /*@__PURE__*/ new Vector3();

const _position = /*@__PURE__*/ new Vector3();
const _scale = /*@__PURE__*/ new Vector3();
const _quaternion = /*@__PURE__*/ new Quaternion();

const _xAxis = /*@__PURE__*/ new Vector3( 1, 0, 0 );
const _yAxis = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _zAxis = /*@__PURE__*/ new Vector3( 0, 0, 1 );

const _addedEvent = new ThreeEvent( 'added' );
const _removedEvent = new ThreeEvent( 'removed' );
const _childaddedEvent = new ThreeEvent( 'childadded' );
const _childremovedEvent = new ThreeEvent( 'childremoved' );

export interface Object3DJSONMetadata {
	version: number;
	type: string;
	generator: string;
}

export interface Object3DJSONObject {
	uuid: string;
	type: string;
	name: string;
	castShadow: boolean;
	receiveShadow: boolean;
	visible: boolean;
	frustumCulled: boolean;
	renderOrder: number;
	static: boolean;
	matrixAutoUpdate: boolean;
	userData?: Record<string, unknown>;
	layers: number;
	matrix: number[];
	up: number[];
	pivot?: number[];
	geometry?: string;
	children?: Object3DJSONObject[];
}

export interface Object3DJSON {
	metadata?: Object3DJSONMetadata;
	geometries?: BufferGeometryJSON[];
	object: Object3DJSONObject;
}

export class Object3DJSONMeta {

	geometries: Record<string, BufferGeometryJSON> = {};

}

export class Object3D extends EventDispatcher {

	static DEFAULT_UP: Vector3 = /*@__PURE__*/ new Vector3( 0, 1, 0 ); // [O14]
	static DEFAULT_MATRIX_AUTO_UPDATE: boolean = true;
	static DEFAULT_MATRIX_WORLD_AUTO_UPDATE: boolean = true;

	get isObject3D(): boolean { return true; }
	get isCamera(): boolean { return false; }
	get isLight(): boolean { return false; } // [O9]
	get isSprite(): boolean { return false; } // [O9]

	readonly id: number = _object3DId ++; // [O5]
	uuid: string;
	name: string;
	type: string;
	parent: Object3D | null;
	children: Object3D[];
	up: Vector3;
	readonly position: Vector3; // [O5]
	readonly rotation: Euler;
	readonly quaternion: Quaternion;
	readonly scale: Vector3;
	readonly modelViewMatrix: Matrix4 = new Matrix4();
	readonly normalMatrix: Matrix3 = new Matrix3();
	matrix: Matrix4;
	matrixWorld: Matrix4;
	matrixAutoUpdate: boolean;
	matrixWorldAutoUpdate: boolean;
	matrixWorldNeedsUpdate: boolean;
	layers: Layers;
	visible: boolean;
	castShadow: boolean;
	receiveShadow: boolean;
	frustumCulled: boolean;
	renderOrder: number;
	animations: unknown[];
	static_: boolean;
	userData: Map<string, unknown>; // [O12]
	pivot: Vector3 | null;

	constructor() {

		super();

		this.uuid = generateUUID();

		this.name = '';
		this.type = 'Object3D';

		this.parent = null;
		this.children = [];

		this.up = Object3D.DEFAULT_UP.clone();

		const position = new Vector3();
		const rotation = new Euler();
		const quaternion = new Quaternion();
		const scale = new Vector3( 1, 1, 1 );

		// [O6]
		const onRotationChange = (): void => {

			quaternion.setFromEuler( rotation, false );

		};

		const onQuaternionChange = (): void => {

			rotation.setFromQuaternion( quaternion, undefined, false );

		};

		rotation._onChange( onRotationChange );
		quaternion._onChange( onQuaternionChange );

		this.position = position;
		this.rotation = rotation;
		this.quaternion = quaternion;
		this.scale = scale;

		this.matrix = new Matrix4();
		this.matrixWorld = new Matrix4();

		this.matrixAutoUpdate = Object3D.DEFAULT_MATRIX_AUTO_UPDATE;

		this.matrixWorldAutoUpdate = Object3D.DEFAULT_MATRIX_WORLD_AUTO_UPDATE; // checked by the renderer
		this.matrixWorldNeedsUpdate = false;

		this.layers = new Layers();
		this.visible = true;

		this.castShadow = false;
		this.receiveShadow = false;

		this.frustumCulled = true;
		this.renderOrder = 0;

		this.animations = [];

		this.static_ = false;

		this.userData = new Map();

		this.pivot = null;

	}

	applyMatrix4(matrix: Matrix4): void {

		if ( this.matrixAutoUpdate ) this.updateMatrix();

		this.matrix.premultiply( matrix );

		this.matrix.decompose( this.position, this.quaternion, this.scale );

	}

	applyQuaternion(q: Quaternion): Object3D {

		this.quaternion.premultiply( q );

		return this;

	}

	setRotationFromAxisAngle(axis: Vector3, angle: number): void {

		this.quaternion.setFromAxisAngle( axis, angle );

	}

	setRotationFromEuler(euler: Euler): void {

		this.quaternion.setFromEuler( euler, true );

	}

	setRotationFromMatrix(m: Matrix4): void {

		this.quaternion.setFromRotationMatrix( m );

	}

	setRotationFromQuaternion(q: Quaternion): void {

		this.quaternion.copy( q );

	}

	rotateOnAxis(axis: Vector3, angle: number): Object3D {

		_q1.setFromAxisAngle( axis, angle );

		this.quaternion.multiply( _q1 );

		return this;

	}

	rotateOnWorldAxis(axis: Vector3, angle: number): Object3D {

		_q1.setFromAxisAngle( axis, angle );

		this.quaternion.premultiply( _q1 );

		return this;

	}

	rotateX(angle: number): Object3D {

		return this.rotateOnAxis( _xAxis, angle );

	}

	rotateY(angle: number): Object3D {

		return this.rotateOnAxis( _yAxis, angle );

	}

	rotateZ(angle: number): Object3D {

		return this.rotateOnAxis( _zAxis, angle );

	}

	translateOnAxis(axis: Vector3, distance: number): Object3D {

		_v1.copy( axis ).applyQuaternion( this.quaternion );

		this.position.add( _v1.multiplyScalar( distance ) );

		return this;

	}

	translateX(distance: number): Object3D {

		return this.translateOnAxis( _xAxis, distance );

	}

	translateY(distance: number): Object3D {

		return this.translateOnAxis( _yAxis, distance );

	}

	translateZ(distance: number): Object3D {

		return this.translateOnAxis( _zAxis, distance );

	}

	localToWorld(vector: Vector3): Vector3 {

		this.updateWorldMatrix( true, false );

		return vector.applyMatrix4( this.matrixWorld );

	}

	worldToLocal(vector: Vector3): Vector3 {

		this.updateWorldMatrix( true, false );

		return vector.applyMatrix4( _m1.copy( this.matrixWorld ).invert() );

	}

	lookAt(x: Vector3 | number, y: number = 0, z: number = 0): void {

		// This method does not support objects having non-uniformly-scaled parent(s)

		if ( x instanceof Vector3 ) { // [O9]

			_target.copy( x );

		} else {

			_target.set( x, y, z );

		}

		const parent = this.parent;

		this.updateWorldMatrix( true, false );

		_position.setFromMatrixPosition( this.matrixWorld );

		if ( this.isCamera || this.isLight ) {

			_m1.lookAt( _position, _target, this.up );

		} else {

			_m1.lookAt( _target, _position, this.up );

		}

		this.quaternion.setFromRotationMatrix( _m1 );

		if ( parent ) {

			_m1.extractRotation( parent.matrixWorld );
			_q1.setFromRotationMatrix( _m1 );
			this.quaternion.premultiply( _q1.invert() );

		}

	}

	add(...objects: Object3D[]): Object3D { // [O7]

		if ( objects.length > 1 ) {

			for ( let i = 0; i < objects.length; i ++ ) {

				this.add( objects[ i ]! );

			}

			return this;

		}

		const object = objects[ 0 ];
		if ( object === undefined ) return this;

		if ( object === this ) {

			error( 'Object3D.add: object can\'t be added as a child of itself.', object );
			return this;

		}

		if ( object.isObject3D ) {

			object.removeFromParent();
			object.parent = this;
			this.children.push( object );

			object.dispatchEvent( _addedEvent );

			_childaddedEvent.child = object;
			this.dispatchEvent( _childaddedEvent );
			_childaddedEvent.child = null;

		} else {

			error( 'Object3D.add: object not an instance of THREE.Object3D.', object );

		}

		return this;

	}

	remove(...objects: Object3D[]): Object3D { // [O7]

		if ( objects.length > 1 ) {

			for ( let i = 0; i < objects.length; i ++ ) {

				this.remove( objects[ i ]! );

			}

			return this;

		}

		const object = objects[ 0 ];
		if ( object === undefined ) return this;

		const index = this.children.indexOf( object );

		if ( index !== - 1 ) {

			object.parent = null;
			this.children.splice( index, 1 );

			object.dispatchEvent( _removedEvent );

			_childremovedEvent.child = object;
			this.dispatchEvent( _childremovedEvent );
			_childremovedEvent.child = null;

		}

		return this;

	}

	removeFromParent(): Object3D {

		const parent = this.parent;

		if ( parent !== null ) {

			parent.remove( this );

		}

		return this;

	}

	clear(): Object3D {

		// [O8] return this.remove( ... this.children );
		const children = this.children.slice( 0 );
		for ( let i = 0; i < children.length; i ++ ) this.remove( children[ i ]! );
		return this;

	}

	attach(object: Object3D): Object3D {

		// adds object as a child of this, while maintaining the object's world transform

		// Note: This method does not support scene graphs having non-uniformly-scaled nodes(s)

		this.updateWorldMatrix( true, false );

		_m1.copy( this.matrixWorld ).invert();

		const oparent = object.parent;
		if ( oparent !== null ) {

			oparent.updateWorldMatrix( true, false );

			_m1.multiply( oparent.matrixWorld );

		}

		object.applyMatrix4( _m1 );

		object.removeFromParent();
		object.parent = this;
		this.children.push( object );

		object.updateWorldMatrix( false, true );

		object.dispatchEvent( _addedEvent );

		_childaddedEvent.child = object;
		this.dispatchEvent( _childaddedEvent );
		_childaddedEvent.child = null;

		return this;

	}

	_property( name: string ): unknown {

		switch ( name ) {

			case 'id': return this.id;
			case 'uuid': return this.uuid;
			case 'name': return this.name;
			case 'type': return this.type;
			case 'parent': return this.parent;
			case 'visible': return this.visible;
			case 'castShadow': return this.castShadow;
			case 'receiveShadow': return this.receiveShadow;
			case 'frustumCulled': return this.frustumCulled;
			case 'renderOrder': return this.renderOrder;
			case 'static': return this.static_;
			case 'matrixAutoUpdate': return this.matrixAutoUpdate;
			case 'matrixWorldAutoUpdate': return this.matrixWorldAutoUpdate;
			case 'matrixWorldNeedsUpdate': return this.matrixWorldNeedsUpdate;
			default: return undefined;

		}

	}

	getObjectByProperty( name: string, value: unknown ): Object3D | undefined {

		if ( this._property( name ) === value ) return this;

		for ( let i = 0, l = this.children.length; i < l; i ++ ) {

			const child = this.children[ i ]!;
			const object = child.getObjectByProperty( name, value );

			if ( object !== undefined ) {

				return object;

			}

		}

		return undefined;

	}

	getObjectsByProperty( name: string, value: unknown, result: Object3D[] = [] ): Object3D[] {

		if ( this._property( name ) === value ) result.push( this );

		const children = this.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			children[ i ]!.getObjectsByProperty( name, value, result );

		}

		return result;

	}

	toJSON( meta?: Object3DJSONMeta | string ): Object3DJSON {

		// meta is a string when called from JSON.stringify
		const isRootObject = ( meta === undefined || typeof meta === 'string' );

		const m = ( meta === undefined || typeof meta === 'string' ) ? new Object3DJSONMeta() : meta;

		const object: Object3DJSONObject = {
			uuid: this.uuid,
			type: this.type,
			name: this.name,
			castShadow: this.castShadow,
			receiveShadow: this.receiveShadow,
			visible: this.visible,
			frustumCulled: this.frustumCulled,
			renderOrder: this.renderOrder,
			static: this.static_,
			matrixAutoUpdate: this.matrixAutoUpdate,
			layers: this.layers.mask,
			matrix: this.matrix.toArray(),
			up: this.up.toArray()
		};

		if ( this.userData.size > 0 ) {

			const userData: Record<string, unknown> = {};
			for ( const [ k, v ] of this.userData ) userData[ k ] = v;
			object.userData = userData;

		}

		if ( this.pivot !== null ) object.pivot = this.pivot.toArray();

		const geometry = this._geometry();

		if ( geometry !== undefined && this.isSprite === false ) {

			if ( m.geometries[ geometry.uuid ] === undefined ) {

				m.geometries[ geometry.uuid ] = geometry.toJSON();

			}

			object.geometry = geometry.uuid;

		}

		if ( this.children.length > 0 ) {

			const children: Object3DJSONObject[] = [];

			for ( let i = 0; i < this.children.length; i ++ ) {

				children.push( this.children[ i ]!.toJSON( m ).object );

			}

			object.children = children;

		}

		const output: Object3DJSON = { object: object };

		if ( isRootObject ) {

			output.metadata = {
				version: 4.7,
				type: 'Object',
				generator: 'Object3D.toJSON'
			};

			const geometries: BufferGeometryJSON[] = [];

			for ( const key in m.geometries ) {

				const data = m.geometries[ key ]!;
				geometries.push( { uuid: data.uuid, type: data.type, name: data.name, data: data.data } );

			}

			if ( geometries.length > 0 ) output.geometries = geometries;

		}

		return output;

	}

	raycast( raycaster: Raycaster, intersects: Intersection[] ): boolean {

		return true;

	}

	_geometry(): BufferGeometry | undefined {

		return undefined;

	}

	_vertexPosition( index: number, target: Vector3 ): boolean {

		return false;

	}

	getObjectById(id: number): Object3D | undefined {

		if ( this.id === id ) return this;

		for ( let i = 0, l = this.children.length; i < l; i ++ ) {

			const object = this.children[ i ]!.getObjectById( id );

			if ( object !== undefined ) {

				return object;

			}

		}

		return undefined;

	}

	getObjectByName(name: string): Object3D | undefined {

		if ( this.name === name ) return this;

		for ( let i = 0, l = this.children.length; i < l; i ++ ) {

			const object = this.children[ i ]!.getObjectByName( name );

			if ( object !== undefined ) {

				return object;

			}

		}

		return undefined;

	}

	getWorldPosition(target: Vector3): Vector3 {

		this.updateWorldMatrix( true, false );

		return target.setFromMatrixPosition( this.matrixWorld );

	}

	getWorldQuaternion(target: Quaternion): Quaternion {

		this.updateWorldMatrix( true, false );

		this.matrixWorld.decompose( _position, target, _scale );

		return target;

	}

	getWorldScale(target: Vector3): Vector3 {

		this.updateWorldMatrix( true, false );

		this.matrixWorld.decompose( _position, _quaternion, target );

		return target;

	}

	getWorldDirection(target: Vector3): Vector3 {

		this.updateWorldMatrix( true, false );

		const e = this.matrixWorld.elements;

		return target.set( e[ 8 ]!, e[ 9 ]!, e[ 10 ]! ).normalize();

	}

	traverse(callback: (object: Object3D) => void): void {

		callback( this );

		const children = this.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			children[ i ]!.traverse( callback );

		}

	}

	traverseVisible(callback: (object: Object3D) => void): void {

		if ( this.visible === false ) return;

		callback( this );

		const children = this.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			children[ i ]!.traverseVisible( callback );

		}

	}

	traverseAncestors(callback: (object: Object3D) => void): void {

		const parent = this.parent;

		if ( parent !== null ) {

			callback( parent );

			parent.traverseAncestors( callback );

		}

	}

	updateMatrix(): void {

		this.matrix.compose( this.position, this.quaternion, this.scale );

		const pivot = this.pivot;

		if ( pivot !== null ) {

			const px = pivot.x, py = pivot.y, pz = pivot.z;
			const te = this.matrix.elements;

			te[ 12 ]! += px - te[ 0 ]! * px - te[ 4 ]! * py - te[ 8 ]! * pz;
			te[ 13 ]! += py - te[ 1 ]! * px - te[ 5 ]! * py - te[ 9 ]! * pz;
			te[ 14 ]! += pz - te[ 2 ]! * px - te[ 6 ]! * py - te[ 10 ]! * pz;

		}

		this.matrixWorldNeedsUpdate = true;

	}

	updateMatrixWorld(force: boolean = false): void {

		if ( this.matrixAutoUpdate ) this.updateMatrix();

		if ( this.matrixWorldNeedsUpdate || force ) {

			if ( this.matrixWorldAutoUpdate === true ) {

				const parent = this.parent;
				if ( parent === null ) {

					this.matrixWorld.copy( this.matrix );

				} else {

					this.matrixWorld.multiplyMatrices( parent.matrixWorld, this.matrix );

				}

			}

			this.matrixWorldNeedsUpdate = false;

			force = true;

		}

		// make sure descendants are updated if required

		const children = this.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			const child = children[ i ]!;

			child.updateMatrixWorld( force );

		}

	}

	updateWorldMatrix(updateParents: boolean, updateChildren: boolean, force: boolean = false): void {

		const parent = this.parent;

		if ( updateParents === true && parent !== null ) {

			parent.updateWorldMatrix( true, false );

		}

		if ( this.matrixAutoUpdate ) this.updateMatrix();

		if ( this.matrixWorldNeedsUpdate || force ) {

			if ( this.matrixWorldAutoUpdate === true ) {

				if ( parent === null ) {

					this.matrixWorld.copy( this.matrix );

				} else {

					this.matrixWorld.multiplyMatrices( parent.matrixWorld, this.matrix );

				}

			}

			this.matrixWorldNeedsUpdate = false;

			force = true;

		}

		// make sure descendants are updated

		if ( updateChildren === true ) {

			const children = this.children;

			for ( let i = 0, l = children.length; i < l; i ++ ) {

				const child = children[ i ]!;

				child.updateWorldMatrix( false, true, force );

			}

		}

	}

	clone(recursive?: boolean): Object3D { // [O11]

		return new Object3D().copy( this, recursive );

	}

	copy(source: Object3D, recursive: boolean = true): Object3D {

		this.name = source.name;

		this.up.copy( source.up );

		this.position.copy( source.position );
		this.rotation.order = source.rotation.order;
		this.quaternion.copy( source.quaternion );
		this.scale.copy( source.scale );

		const pivot = source.pivot;
		this.pivot = ( pivot !== null ) ? pivot.clone() : null;

		this.matrix.copy( source.matrix );
		this.matrixWorld.copy( source.matrixWorld );

		this.matrixAutoUpdate = source.matrixAutoUpdate;

		this.matrixWorldAutoUpdate = source.matrixWorldAutoUpdate;
		this.matrixWorldNeedsUpdate = source.matrixWorldNeedsUpdate;

		this.layers.mask = source.layers.mask;
		this.visible = source.visible;

		this.castShadow = source.castShadow;
		this.receiveShadow = source.receiveShadow;

		this.frustumCulled = source.frustumCulled;
		this.renderOrder = source.renderOrder;

		this.static_ = source.static_;

		this.animations = source.animations.slice();

		this.userData = new Map( source.userData );

		if ( recursive === true ) {

			for ( let i = 0; i < source.children.length; i ++ ) {

				const child = source.children[ i ]!;
				this.add( child.clone() );

			}

		}

		return this;

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

}
