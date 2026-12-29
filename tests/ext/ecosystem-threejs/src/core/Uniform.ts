// Ported to the Typelith subset from three.js r186, src/core/Uniform.js. MIT, see LICENSE.
import { Vector2 } from '../math/Vector2.js';
import { Vector3 } from '../math/Vector3.js';
import { Vector4 } from '../math/Vector4.js';
import { Quaternion } from '../math/Quaternion.js';
import { Matrix3 } from '../math/Matrix3.js';
import { Matrix4 } from '../math/Matrix4.js';
import { Color } from '../math/Color.js';

export type UniformValue = number | string | boolean | Vector2 | Vector3 | Vector4 | Quaternion | Matrix3 | Matrix4 | Color;

function cloneValue( v: UniformValue ): UniformValue {

	if ( v instanceof Vector2 ) return v.clone();
	if ( v instanceof Vector3 ) return v.clone();
	if ( v instanceof Vector4 ) return v.clone();
	if ( v instanceof Quaternion ) return v.clone();
	if ( v instanceof Matrix3 ) return v.clone();
	if ( v instanceof Matrix4 ) return v.clone();
	if ( v instanceof Color ) return v.clone();
	return v;

}

class Uniform {

	value: UniformValue;

	constructor( value: UniformValue ) {

		this.value = value;

	}

	clone(): Uniform {

		return new Uniform( cloneValue( this.value ) );

	}

}

export { Uniform };
