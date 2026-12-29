// Ported to the Typelith subset from three.js r186, math/Sphere.js. MIT, see LICENSE.
import { Vector3 } from "./Vector3.js";
import type { Matrix4 } from "./Matrix4.js";
import { Box3 } from "./Box3.js";
import type { Plane } from "./Plane.js";

const _box = /*@__PURE__*/ new Box3();

const _v1 = /*@__PURE__*/ new Vector3();

const _v2 = /*@__PURE__*/ new Vector3();

export interface SphereJSON {
	radius: number;
	center: number[];
}

class Sphere {

	center: Vector3;

	radius: number;

	get isSphere(): boolean { return true; }

	constructor(center: Vector3 = new Vector3(), radius: number = - 1) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */

		/**
		 * The center of the sphere
		 *
		 * @type {Vector3}
		 */
		this.center = center;

		/**
		 * The radius of the sphere.
		 *
		 * @type {number}
		 */
		this.radius = radius;

	}

	set(center: Vector3, radius: number): Sphere {

		this.center.copy( center );
		this.radius = radius;

		return this;

	}

	setFromPoints(points: Vector3[], optionalCenter?: Vector3): Sphere {

		const center = this.center;

		if ( optionalCenter !== undefined ) {

			center.copy( optionalCenter );

		} else {

			_box.setFromPoints( points ).getCenter( center );

		}

		let maxRadiusSq = 0;

		for ( let i = 0, il = points.length; i < il; i ++ ) {

			maxRadiusSq = Math.max( maxRadiusSq, center.distanceToSquared( points[ i ]! ) );

		}

		this.radius = Math.sqrt( maxRadiusSq );

		return this;

	}

	copy(sphere: Sphere): Sphere {

		this.center.copy( sphere.center );
		this.radius = sphere.radius;

		return this;

	}

	isEmpty(): boolean {

		return ( this.radius < 0 );

	}

	makeEmpty(): Sphere {

		this.center.set( 0, 0, 0 );
		this.radius = - 1;

		return this;

	}

	containsPoint(point: Vector3): boolean {

		return ( point.distanceToSquared( this.center ) <= ( this.radius * this.radius ) );

	}

	distanceToPoint(point: Vector3): number {

		return ( point.distanceTo( this.center ) - this.radius );

	}

	intersectsSphere(sphere: Sphere): boolean {

		const radiusSum = this.radius + sphere.radius;

		return sphere.center.distanceToSquared( this.center ) <= ( radiusSum * radiusSum );

	}

	intersectsBox(box: Box3): boolean {

		return box.intersectsSphere( this );

	}

	intersectsPlane(plane: Plane): boolean {

		return Math.abs( plane.distanceToPoint( this.center ) ) <= this.radius;

	}

	clampPoint(point: Vector3, target: Vector3): Vector3 {

		const deltaLengthSq = this.center.distanceToSquared( point );

		target.copy( point );

		if ( deltaLengthSq > ( this.radius * this.radius ) ) {

			target.sub( this.center ).normalize();
			target.multiplyScalar( this.radius ).add( this.center );

		}

		return target;

	}

	getBoundingBox(target: Box3): Box3 {

		if ( this.isEmpty() ) {

			// Empty sphere produces empty bounding box
			target.makeEmpty();
			return target;

		}

		target.set( this.center, this.center );
		target.expandByScalar( this.radius );

		return target;

	}

	applyMatrix4(matrix: Matrix4): Sphere {

		this.center.applyMatrix4( matrix );
		this.radius = this.radius * matrix.getMaxScaleOnAxis();

		return this;

	}

	translate(offset: Vector3): Sphere {

		this.center.add( offset );

		return this;

	}

	expandByPoint(point: Vector3): Sphere {

		if ( this.isEmpty() ) {

			this.center.copy( point );

			this.radius = 0;

			return this;

		}

		_v1.subVectors( point, this.center );

		const lengthSq = _v1.lengthSq();

		if ( lengthSq > ( this.radius * this.radius ) ) {

			// calculate the minimal sphere

			const length = Math.sqrt( lengthSq );

			const delta = ( length - this.radius ) * 0.5;

			this.center.addScaledVector( _v1, delta / length );

			this.radius += delta;

		}

		return this;

	}

	union(sphere: Sphere): Sphere {

		if ( sphere.isEmpty() ) {

			return this;

		}

		if ( this.isEmpty() ) {

			this.copy( sphere );

			return this;

		}

		if ( this.center.equals( sphere.center ) === true ) {

			 this.radius = Math.max( this.radius, sphere.radius );

		} else {

			_v2.subVectors( sphere.center, this.center ).setLength( sphere.radius );

			this.expandByPoint( _v1.copy( sphere.center ).add( _v2 ) );

			this.expandByPoint( _v1.copy( sphere.center ).sub( _v2 ) );

		}

		return this;

	}

	equals(sphere: Sphere): boolean {

		return sphere.center.equals( this.center ) && ( sphere.radius === this.radius );

	}

	clone(): Sphere {

		return new Sphere().copy( this );

	}

	toJSON(): SphereJSON {

		return {
			radius: this.radius,
			center: this.center.toArray()
		};

	}

	fromJSON( json: SphereJSON ): Sphere {

		this.radius = json.radius;
		this.center.fromArray( json.center );
		return this;

	}

}

export { Sphere };
