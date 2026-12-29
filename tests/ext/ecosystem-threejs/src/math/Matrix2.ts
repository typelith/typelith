// Ported to the Typelith subset from three.js r186, math/Matrix2.js. MIT, see LICENSE.

class Matrix2 {

	elements: number[];

	get isMatrix2(): boolean { return true; }

	constructor(n11?: number, n12?: number, n21?: number, n22?: number) {

		/**
		 * A column-major list of matrix values.
		 *
		 * @type {Array<number>}
		 */
		this.elements = [
			1, 0,
			0, 1,
		];

		if ( n11 !== undefined ) {

			this.set( n11, n12!, n21!, n22! );

		}

	}

	identity(): Matrix2 {

		this.set(
			1, 0,
			0, 1,
		);

		return this;

	}

	fromArray(array: number[], offset: number = 0): Matrix2 {

		for ( let i = 0; i < 4; i ++ ) {

			this.elements[ i ] = array[ i + offset ]!;

		}

		return this;

	}

	set(n11: number, n12: number, n21: number, n22: number): Matrix2 {

		const te = this.elements;

		te[ 0 ] = n11; te[ 2 ] = n12;
		te[ 1 ] = n21; te[ 3 ] = n22;

		return this;

	}

}
