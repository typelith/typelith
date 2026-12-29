// Ported to the Typelith subset from three.js r186, math/Spherical.js. MIT, see LICENSE.
import type { Vector3 } from "./Vector3.js";
import { clamp } from './MathUtils.js';

class Spherical {

	radius: number;

	phi: number;

	theta: number;

	constructor(radius: number = 1, phi: number = 0, theta: number = 0) {

		/**
		 * The radius, or the Euclidean distance (straight-line distance) from the point to the origin.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.radius = radius;

		/**
		 * The polar angle in radians from the y (up) axis.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.phi = phi;

		/**
		 * The equator/azimuthal angle in radians around the y (up) axis.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.theta = theta;

	}

	set(radius: number, phi: number, theta: number): Spherical {

		this.radius = radius;
		this.phi = phi;
		this.theta = theta;

		return this;

	}

	copy(other: Spherical): Spherical {

		this.radius = other.radius;
		this.phi = other.phi;
		this.theta = other.theta;

		return this;

	}

	makeSafe(): Spherical {

		const EPS = 0.000001;
		this.phi = clamp( this.phi, EPS, Math.PI - EPS );

		return this;

	}

	setFromVector3(v: Vector3): Spherical {

		return this.setFromCartesianCoords( v.x, v.y, v.z );

	}

	setFromCartesianCoords(x: number, y: number, z: number): Spherical {

		this.radius = Math.sqrt( x * x + y * y + z * z );

		if ( this.radius === 0 ) {

			this.theta = 0;
			this.phi = 0;

		} else {

			this.theta = Math.atan2( x, z );
			this.phi = Math.acos( clamp( y / this.radius, - 1, 1 ) );

		}

		return this;

	}

	clone(): Spherical {

		return new Spherical().copy( this );

	}

}

export { Spherical };
