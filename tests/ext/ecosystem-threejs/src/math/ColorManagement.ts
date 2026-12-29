// Ported to the Typelith subset from three.js r186, math/ColorManagement.js. MIT, see LICENSE.
import { Matrix3 } from "./Matrix3.js";
import type { Color } from "./Color.js";
import type { Vector3 } from "./Vector3.js";
import { SRGBColorSpace, LinearSRGBColorSpace, SRGBTransfer, LinearTransfer, NoColorSpace } from '../constants.js';
import { warnOnce } from '../utils.js';

const LINEAR_REC709_TO_XYZ = /*@__PURE__*/ new Matrix3().set(
	0.4123908, 0.3575843, 0.1804808,
	0.2126390, 0.7151687, 0.0721923,
	0.0193308, 0.1191948, 0.9505322
);

const XYZ_TO_LINEAR_REC709 = /*@__PURE__*/ new Matrix3().set(
	3.2409699, - 1.5373832, - 0.4986108,
	- 0.9692436, 1.8759675, 0.0415551,
	0.0556301, - 0.2039770, 1.0569715
);

export interface ColorSpaceDefinition {
	primaries: number[];
	whitePoint: number[];
	transfer: string;
	toXYZ: Matrix3;
	fromXYZ: Matrix3;
	luminanceCoefficients: number[];
	unpackColorSpace: string | undefined; // workingColorSpaceConfig.unpackColorSpace
	drawingBufferColorSpace: string | undefined; // outputColorSpaceConfig.drawingBufferColorSpace
	toneMappingMode: string | undefined; // outputColorSpaceConfig.toneMappingMode
}

class ColorManagementImpl {

	enabled: boolean = true;

	workingColorSpace: string = LinearSRGBColorSpace;

	spaces: Map<string, ColorSpaceDefinition> = new Map();

	convert( color: Color, sourceColorSpace: string, targetColorSpace: string ): Color {

		if ( this.enabled === false || sourceColorSpace === targetColorSpace || ! sourceColorSpace || ! targetColorSpace ) {

			return color;

		}

		const source = this.spaces.get( sourceColorSpace )!;
		const target = this.spaces.get( targetColorSpace )!;

		if ( source.transfer === SRGBTransfer ) {

			color.r = SRGBToLinear( color.r );
			color.g = SRGBToLinear( color.g );
			color.b = SRGBToLinear( color.b );

		}

		if ( source.primaries !== target.primaries ) {

			color.applyMatrix3( source.toXYZ );
			color.applyMatrix3( target.fromXYZ );

		}

		if ( target.transfer === SRGBTransfer ) {

			color.r = LinearToSRGB( color.r );
			color.g = LinearToSRGB( color.g );
			color.b = LinearToSRGB( color.b );

		}

		return color;

	}

	workingToColorSpace( color: Color, targetColorSpace: string ): Color {

		return this.convert( color, this.workingColorSpace, targetColorSpace );

	}

	colorSpaceToWorking( color: Color, sourceColorSpace: string ): Color {

		return this.convert( color, sourceColorSpace, this.workingColorSpace );

	}

	getPrimaries( colorSpace: string ): number[] {

		return this.spaces.get( colorSpace )!.primaries;

	}

	getTransfer( colorSpace: string ): string {

		if ( colorSpace === NoColorSpace ) return LinearTransfer;

		return this.spaces.get( colorSpace )!.transfer;

	}

	getToneMappingMode( colorSpace: string ): string {

		return this.spaces.get( colorSpace )!.toneMappingMode || 'standard';

	}

	getLuminanceCoefficients( target: Vector3, colorSpace: string = this.workingColorSpace ): Vector3 {

		return target.fromArray( this.spaces.get( colorSpace )!.luminanceCoefficients );

	}

	define( colorSpaces: Map<string, ColorSpaceDefinition> ): void {

		for ( const [ name, def ] of colorSpaces ) this.spaces.set( name, def );

	}

	// Internal APIs

	_getMatrix( targetMatrix: Matrix3, sourceColorSpace: string, targetColorSpace: string ): Matrix3 {

		return targetMatrix
			.copy( this.spaces.get( sourceColorSpace )!.toXYZ )
			.multiply( this.spaces.get( targetColorSpace )!.fromXYZ );

	}

	_getDrawingBufferColorSpace( colorSpace: string ): string | undefined {

		return this.spaces.get( colorSpace )!.drawingBufferColorSpace;

	}

	_getUnpackColorSpace( colorSpace: string = this.workingColorSpace ): string | undefined {

		return this.spaces.get( colorSpace )!.unpackColorSpace;

	}

	// Deprecated

	fromWorkingColorSpace( color: Color, targetColorSpace: string ): Color {

		warnOnce( 'ColorManagement: .fromWorkingColorSpace() has been renamed to .workingToColorSpace().' ); // @deprecated, r177

		return this.workingToColorSpace( color, targetColorSpace );

	}

	toWorkingColorSpace( color: Color, sourceColorSpace: string ): Color {

		warnOnce( 'ColorManagement: .toWorkingColorSpace() has been renamed to .colorSpaceToWorking().' ); // @deprecated, r177

		return this.colorSpaceToWorking( color, sourceColorSpace );

	}

}

function createColorManagement(): ColorManagementImpl {

	const ColorManagement = new ColorManagementImpl();

	/******************************************************************************
	 * sRGB definitions
	 */

	const REC709_PRIMARIES = [ 0.640, 0.330, 0.300, 0.600, 0.150, 0.060 ];
	const REC709_LUMINANCE_COEFFICIENTS = [ 0.2126, 0.7152, 0.0722 ];
	const D65 = [ 0.3127, 0.3290 ];

	const defs: Map<string, ColorSpaceDefinition> = new Map();

	defs.set( LinearSRGBColorSpace, {
		primaries: REC709_PRIMARIES,
		whitePoint: D65,
		transfer: LinearTransfer,
		toXYZ: LINEAR_REC709_TO_XYZ,
		fromXYZ: XYZ_TO_LINEAR_REC709,
		luminanceCoefficients: REC709_LUMINANCE_COEFFICIENTS,
		unpackColorSpace: SRGBColorSpace,
		drawingBufferColorSpace: SRGBColorSpace,
		toneMappingMode: undefined
	} );

	defs.set( SRGBColorSpace, {
		primaries: REC709_PRIMARIES,
		whitePoint: D65,
		transfer: SRGBTransfer,
		toXYZ: LINEAR_REC709_TO_XYZ,
		fromXYZ: XYZ_TO_LINEAR_REC709,
		luminanceCoefficients: REC709_LUMINANCE_COEFFICIENTS,
		unpackColorSpace: undefined,
		drawingBufferColorSpace: SRGBColorSpace,
		toneMappingMode: undefined
	} );

	ColorManagement.define( defs );

	return ColorManagement;

}

export const ColorManagement = /*@__PURE__*/ createColorManagement();

export function SRGBToLinear( c: number ): number {

	return ( c < 0.04045 ) ? c * 0.0773993808 : Math.pow( c * 0.9478672986 + 0.0521327014, 2.4 );

}

export function LinearToSRGB( c: number ): number {

	return ( c < 0.0031308 ) ? c * 12.92 : 1.055 * ( Math.pow( c, 0.41666 ) ) - 0.055;

}
