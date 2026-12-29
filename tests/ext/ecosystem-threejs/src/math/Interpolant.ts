// Ported to the Typelith subset from three.js r186, math/Interpolant.js. MIT, see LICENSE.
export interface InterpolantSettings {
	endingStart: number;
	endingEnd: number;
}

function at( pp: number[], i: number ): number | undefined {

	return i >= 0 && i < pp.length ? pp[ i ] : undefined;

}

function newBuffer( n: number ): number[] {

	const r: number[] = [];
	for ( let i = 0; i < n; i ++ ) r.push( 0 );
	return r;

}

class Interpolant {

	parameterPositions: number[] | null;
	_cachedIndex: number;
	resultBuffer: number[];
	sampleValues: number[] | null;
	valueSize: number;
	settings: InterpolantSettings | null;
	DefaultSettings_: InterpolantSettings;


		constructor( parameterPositions: number[] | null, sampleValues: number[] | null, sampleSize: number, resultBuffer?: number[] | null ) {

				this.parameterPositions = parameterPositions;

				this._cachedIndex = 0;

				this.resultBuffer = resultBuffer !== undefined && resultBuffer !== null ? resultBuffer : newBuffer( sampleSize );

				this.sampleValues = sampleValues;

				this.valueSize = sampleSize;

				this.settings = null;

				this.DefaultSettings_ = { endingStart: 0, endingEnd: 0 };

	}

		evaluate( t: number ): number[] {

		const pp = this.parameterPositions!;
		let i1 = this._cachedIndex,
			t1 = at( pp, i1 ),
			t0 = at( pp, i1 - 1 );

		validate_interval: {

			seek: {

				let right: number;

				linear_scan: {

					//- See http://jsperf.com/comparison-to-undefined/3
					//- slower code:
					//-
					//- 				if ( t >= t1 || t1 === undefined ) {
					forward_scan: if ( ! ( t1 !== undefined && t < t1 ) ) {

						for ( let giveUpAt = i1 + 2; ; ) {

							if ( t1 === undefined ) {

								if ( t0 !== undefined && t < t0 ) break forward_scan;

								// after end

								i1 = pp.length;
								this._cachedIndex = i1;
								return this.copySampleValue_( i1 - 1 );

							}

							if ( i1 === giveUpAt ) break; // this loop

							t0 = t1;
							t1 = at( pp, ++ i1 );

							if ( t1 !== undefined && t < t1 ) {

								// we have arrived at the sought interval
								break seek;

							}

						}

						// prepare binary search on the right side of the index
						right = pp.length;
						break linear_scan;

					}

					//- slower code:
					//-					if ( t < t0 || t0 === undefined ) {
					if ( ! ( t0 !== undefined && t >= t0 ) ) {

						// looping?

						const t1global = at( pp, 1 );

						if ( t1global !== undefined && t < t1global ) {

							i1 = 2; // + 1, using the scan for the details
							t0 = t1global;

						}

						// linear reverse scan

						for ( let giveUpAt = i1 - 2; ; ) {

							if ( t0 === undefined ) {

								// before start

								this._cachedIndex = 0;
								return this.copySampleValue_( 0 );

							}

							if ( i1 === giveUpAt ) break; // this loop

							t1 = t0;
							t0 = at( pp, -- i1 - 1 );

							if ( t0 !== undefined && t >= t0 ) {

								// we have arrived at the sought interval
								break seek;

							}

						}

						// prepare binary search on the left side of the index
						right = i1;
						i1 = 0;
						break linear_scan;

					}

					// the interval is valid

					break validate_interval;

				} // linear scan

				// binary search

				while ( i1 < right ) {

					const mid = ( i1 + right ) >>> 1;

					if ( t < pp[ mid ]! ) {

						right = mid;

					} else {

						i1 = mid + 1;

					}

				}

				t1 = at( pp, i1 );
				t0 = at( pp, i1 - 1 );

				// check boundary cases, again

				if ( t0 === undefined ) {

					this._cachedIndex = 0;
					return this.copySampleValue_( 0 );

				}

				if ( t1 === undefined ) {

					i1 = pp.length;
					this._cachedIndex = i1;
					return this.copySampleValue_( i1 - 1 );

				}

			} // seek

			this._cachedIndex = i1;

			this.intervalChanged_( i1, t0!, t1! );

		} // validate_interval

		return this.interpolate_( i1, t0!, t, t1! );

	}

		getSettings_(): InterpolantSettings {

		return this.settings || this.DefaultSettings_;

	}

		copySampleValue_( index: number ): number[] {

		// copies a sample value to the result buffer

		const result = this.resultBuffer,
			values = this.sampleValues,
			stride = this.valueSize,
			offset = index * stride;

		for ( let i = 0; i !== stride; ++ i ) {

			result[ i ] = values![ offset + i ]!;

		}

		return result;

	}

		interpolate_( i1: number, t0: number, t: number, t1: number ): number[] {

		throw new Error( 'THREE.Interpolant: Call to abstract method.' );
		// implementations shall return this.resultBuffer

	}

		intervalChanged_( i1: number, t0: number, t1: number ): void {

		// empty

	}

}

export { Interpolant };
