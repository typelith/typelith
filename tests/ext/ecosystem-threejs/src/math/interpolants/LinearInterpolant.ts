// Ported to the Typelith subset from three.js r186, math/interpolants/LinearInterpolant.js. MIT, see LICENSE.
import { Interpolant } from '../Interpolant.js';

class LinearInterpolant extends Interpolant {

		constructor( parameterPositions: number[] | null, sampleValues: number[] | null, sampleSize: number, resultBuffer?: number[] | null ) {

		super( parameterPositions, sampleValues, sampleSize, resultBuffer );

	}

	override interpolate_( i1: number, t0: number, t: number, t1: number ): number[] {

		const result = this.resultBuffer,
			values = this.sampleValues!,
			stride = this.valueSize,

			offset1 = i1 * stride,
			offset0 = offset1 - stride,

			weight1 = ( t - t0 ) / ( t1 - t0 ),
			weight0 = 1 - weight1;

		for ( let i = 0; i !== stride; ++ i ) {

			result[ i ] =
					values[ offset0 + i ]! * weight0 +
					values[ offset1 + i ]! * weight1;

		}

		return result;

	}

}


export { LinearInterpolant };
