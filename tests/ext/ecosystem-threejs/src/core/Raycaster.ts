// Ported to the Typelith subset from three.js r186, src/core/Raycaster.js. MIT, see LICENSE.
//   R1 `camera.isPerspectiveCamera` / `isOrthographicCamera` → instanceof
import { Matrix4 } from '../math/Matrix4.js';
import { Ray } from '../math/Ray.js';
import type { Vector2 } from '../math/Vector2.js';
import type { Vector3 } from '../math/Vector3.js';
import { Layers } from './Layers.js';
import type { Object3D } from './Object3D.js';
import type { Camera } from '../cameras/Camera.js';
import { PerspectiveCamera } from '../cameras/PerspectiveCamera.js';
import { OrthographicCamera } from '../cameras/OrthographicCamera.js';
import { error } from '../utils.js';

const _matrix = /*@__PURE__*/ new Matrix4();

export interface Face {
	a: number;
	b: number;
	c: number;
	normal: Vector3;
	materialIndex: number;
}

export interface Intersection {
	distance: number;
	point: Vector3;
	object: Object3D;
	distanceToRay?: number;
	index?: number;
	face?: Face | null;
	faceIndex?: number | null;
	barycoord?: Vector3 | null;
	uv?: Vector2 | null;
	uv1?: Vector2;
	normal?: Vector3;
}

export interface ThresholdParams {
	threshold: number;
}

export interface RaycasterParams {
	Line: ThresholdParams;
	Points: ThresholdParams;
}

export interface Coords {
	x: number;
	y: number;
}

class Raycaster {

	ray: Ray;
	near: number;
	far: number;
	camera: Camera | null = null;
	layers: Layers = new Layers();
	params: RaycasterParams = { Line: { threshold: 1 }, Points: { threshold: 1 } };

	constructor( origin?: Vector3, direction?: Vector3, near: number = 0, far: number = Infinity ) {

		this.ray = new Ray( origin, direction );
		this.near = near;
		this.far = far;

	}

	set( origin: Vector3, direction: Vector3 ): void {

		// direction is assumed to be normalized (for accurate distance calculations)

		this.ray.set( origin, direction );

	}

	setFromCamera( coords: Coords, camera: Camera ): void {

		if ( camera instanceof PerspectiveCamera ) {

			this.ray.origin.setFromMatrixPosition( camera.matrixWorld );
			this.ray.direction.set( coords.x, coords.y, 0.5 ).unproject( camera ).sub( this.ray.origin ).normalize();
			this.camera = camera;

		} else if ( camera instanceof OrthographicCamera ) {

			this.ray.origin.set( coords.x, coords.y, camera.projectionMatrix.elements[ 14 ]! ).unproject( camera ); // set origin in plane of camera
			this.ray.direction.set( 0, 0, - 1 ).transformDirection( camera.matrixWorld );
			this.camera = camera;

		} else {

			error( 'Raycaster: Unsupported camera type: ' + camera.type );

		}

	}

	setFromXRController( controller: Object3D ): Raycaster {

		_matrix.identity().extractRotation( controller.matrixWorld );

		this.ray.origin.setFromMatrixPosition( controller.matrixWorld );
		this.ray.direction.set( 0, 0, - 1 ).applyMatrix4( _matrix );

		return this;

	}

	intersectObject( object: Object3D, recursive: boolean = true, intersects: Intersection[] = [] ): Intersection[] {

		intersect( object, this, intersects, recursive );

		intersects.sort( ascSort );

		return intersects;

	}

	intersectObjects( objects: readonly Object3D[], recursive: boolean = true, intersects: Intersection[] = [] ): Intersection[] {

		for ( let i = 0, l = objects.length; i < l; i ++ ) {

			intersect( objects[ i ]!, this, intersects, recursive );

		}

		intersects.sort( ascSort );

		return intersects;

	}

}

function ascSort( a: Intersection, b: Intersection ): number {

	return a.distance - b.distance;

}

function intersect( object: Object3D, raycaster: Raycaster, intersects: Intersection[], recursive: boolean ): void {

	let propagate = true;

	if ( object.layers.test( raycaster.layers ) ) {

		const result = object.raycast( raycaster, intersects );

		if ( result === false ) propagate = false;

	}

	if ( propagate === true && recursive === true ) {

		const children = object.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			intersect( children[ i ]!, raycaster, intersects, true );

		}

	}

}

export { Raycaster };
