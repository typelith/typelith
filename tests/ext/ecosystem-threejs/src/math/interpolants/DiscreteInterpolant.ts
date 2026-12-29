// Ported to the Typelith subset from three.js r186, math/interpolants/DiscreteInterpolant.js. MIT, see LICENSE.
import { Interpolant } from '../Interpolant.js';

class DiscreteInterpolant extends Interpolant {

		constructor( parameterPositions: number[] | null, sampleValues: number[] | null, sampleSize: number, resultBuffer?: number[] | null ) {

		super( parameterPositions, sampleValues, sampleSize, resultBuffer );

	}

	override interpolate_( i1: number, t0: number, t: number, t1: number ): number[] {

		return this.copySampleValue_( i1 - 1 );

	}

}


export { DiscreteInterpolant };
