// Ported to the Typelith subset from three.js r186, math/Plane.js. MIT, see LICENSE.
import { Vector3 } from "./Vector3.js";
import { Matrix3 } from "./Matrix3.js";
import type { Matrix4 } from "./Matrix4.js";
import type { Box3 } from "./Box3.js";
import type { Sphere } from "./Sphere.js";
import type { Line3 } from "./Line3.js";

const _vector1 = /*@__PURE__*/ new Vector3();

const _vector2 = /*@__PURE__*/ new Vector3();

const _normalMatrix = /*@__PURE__*/ new Matrix3();

class Plane {

	normal: Vector3;

	constant: number;

	get isPlane(): boolean { return true; }

	constructor(normal: Vector3 = new Vector3( 1, 0, 0 ), constant: number = 0) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */

		/**
		 * A unit length vector defining the normal of the plane.
		 *
		 * @type {Vector3}
		 */
		this.normal = normal;

		/**
		 * The signed distance from the origin to the plane.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.constant = constant;

	}

	set(normal: Vector3, constant: number): Plane {

		this.normal.copy( normal );
		this.constant = constant;

		return this;

	}

	setComponents(x: number, y: number, z: number, w: number): Plane {

		this.normal.set( x, y, z );
		this.constant = w;

		return this;

	}

	setFromNormalAndCoplanarPoint(normal: Vector3, point: Vector3): Plane {

		this.normal.copy( normal );
		this.constant = - point.dot( this.normal );

		return this;

	}

	setFromCoplanarPoints(a: Vector3, b: Vector3, c: Vector3): Plane {

		const normal = _vector1.subVectors( c, b ).cross( _vector2.subVectors( a, b ) ).normalize();

		// Q: should an error be thrown if normal is zero (e.g. degenerate plane)?

		this.setFromNormalAndCoplanarPoint( normal, a );

		return this;

	}

	copy(plane: Plane): Plane {

		this.normal.copy( plane.normal );
		this.constant = plane.constant;

		return this;

	}

	normalize(): Plane {

		// Note: will lead to a divide by zero if the plane is invalid.

		const inverseNormalLength = 1.0 / this.normal.length();
		this.normal.multiplyScalar( inverseNormalLength );
		this.constant *= inverseNormalLength;

		return this;

	}

	negate(): Plane {

		this.constant *= - 1;
		this.normal.negate();

		return this;

	}

	distanceToPoint(point: Vector3): number {

		return this.normal.dot( point ) + this.constant;

	}

	distanceToSphere(sphere: Sphere): number {

		return this.distanceToPoint( sphere.center ) - sphere.radius;

	}

	projectPoint(point: Vector3, target: Vector3): Vector3 {

		return target.copy( point ).addScaledVector( this.normal, - this.distanceToPoint( point ) );

	}

	intersectLine(line: Line3, target: Vector3, clampToLine: boolean = true): Vector3 | null {

		const direction = line.delta( _vector1 );

		const denominator = this.normal.dot( direction );

		if ( denominator === 0 ) {

			// line is coplanar, return origin
			if ( this.distanceToPoint( line.start ) === 0 ) {

				return target.copy( line.start );

			}

			// Unsure if this is the correct method to handle this case.
			return null;

		}

		const t = - ( line.start.dot( this.normal ) + this.constant ) / denominator;

		if ( ( clampToLine === true ) && ( t < 0 || t > 1 ) ) {

			return null;

		}

		return target.copy( line.start ).addScaledVector( direction, t );

	}

	intersectsLine(line: Line3): boolean {

		// Note: this tests if a line intersects the plane, not whether it (or its end-points) are coplanar with it.

		const startSign = this.distanceToPoint( line.start );
		const endSign = this.distanceToPoint( line.end );

		return ( startSign < 0 && endSign > 0 ) || ( endSign < 0 && startSign > 0 );

	}

	intersectsBox(box: Box3): boolean {

		return box.intersectsPlane( this );

	}

	intersectsSphere(sphere: Sphere): boolean {

		return sphere.intersectsPlane( this );

	}

	coplanarPoint(target: Vector3): Vector3 {

		return target.copy( this.normal ).multiplyScalar( - this.constant );

	}

	applyMatrix4(matrix: Matrix4, optionalNormalMatrix?: Matrix3): Plane {

		const normalMatrix = optionalNormalMatrix || _normalMatrix.getNormalMatrix( matrix );

		const referencePoint = this.coplanarPoint( _vector1 ).applyMatrix4( matrix );

		const normal = this.normal.applyMatrix3( normalMatrix ).normalize();

		this.constant = - referencePoint.dot( normal );

		return this;

	}

	translate(offset: Vector3): Plane {

		this.constant -= offset.dot( this.normal );

		return this;

	}

	equals(plane: Plane): boolean {

		return plane.normal.equals( this.normal ) && ( plane.constant === this.constant );

	}

	clone(): Plane {

		return new Plane().copy( this );

	}

}

export { Plane };
