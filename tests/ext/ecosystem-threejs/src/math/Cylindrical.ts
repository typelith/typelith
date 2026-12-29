// Ported to the Typelith subset from three.js r186, math/Cylindrical.js. MIT, see LICENSE.
import type { Vector3 } from "./Vector3.js";

class Cylindrical {

	radius: number;

	theta: number;

	y: number;

	constructor(radius: number = 1, theta: number = 0, y: number = 0) {

		/**
		 * The distance from the origin to a point in the x-z plane.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.radius = radius;

		/**
		 * A counterclockwise angle in the x-z plane measured in radians from the positive z-axis.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.theta = theta;

		/**
		 * The height above the x-z plane.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.y = y;

	}

	set(radius: number, theta: number, y: number): Cylindrical {

		this.radius = radius;
		this.theta = theta;
		this.y = y;

		return this;

	}

	copy(other: Cylindrical): Cylindrical {

		this.radius = other.radius;
		this.theta = other.theta;
		this.y = other.y;

		return this;

	}

	setFromVector3(v: Vector3): Cylindrical {

		return this.setFromCartesianCoords( v.x, v.y, v.z );

	}

	setFromCartesianCoords(x: number, y: number, z: number): Cylindrical {

		this.radius = Math.sqrt( x * x + z * z );
		this.theta = Math.atan2( x, z );
		this.y = y;

		return this;

	}

	clone(): Cylindrical {

		return new Cylindrical().copy( this );

	}

}

export { Cylindrical };
