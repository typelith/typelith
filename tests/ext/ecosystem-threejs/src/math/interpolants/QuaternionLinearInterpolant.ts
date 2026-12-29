// Ported to the Typelith subset from three.js r186, math/interpolants/QuaternionLinearInterpolant.js. MIT, see LICENSE.
import { Interpolant } from '../Interpolant.js';
import { Quaternion } from '../Quaternion.js';

class QuaternionLinearInterpolant extends Interpolant {

		constructor( parameterPositions: number[] | null, sampleValues: number[] | null, sampleSize: number, resultBuffer?: number[] | null ) {

		super( parameterPositions, sampleValues, sampleSize, resultBuffer );

	}

	override interpolate_( i1: number, t0: number, t: number, t1: number ): number[] {

		const result = this.resultBuffer,
			values = this.sampleValues!,
			stride = this.valueSize,

			alpha = ( t - t0 ) / ( t1 - t0 );

		let offset = i1 * stride;

		for ( let end = offset + stride; offset !== end; offset += 4 ) {

			Quaternion.slerpFlat( result, 0, values, offset - stride, values, offset, alpha );

		}

		return result;

	}

}


export { QuaternionLinearInterpolant };
