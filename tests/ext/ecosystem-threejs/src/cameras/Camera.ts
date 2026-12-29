// Ported to the Typelith subset from three.js r186, src/cameras/Camera.js. MIT, see LICENSE.
import { WebGLCoordinateSystem } from "../constants.js";
import { Matrix4 } from "../math/Matrix4.js";
import { Object3D } from "../core/Object3D.js";
import { Vector3 } from "../math/Vector3.js";
import { Quaternion } from "../math/Quaternion.js";

const _position = /*@__PURE__*/ new Vector3();
const _quaternion = /*@__PURE__*/ new Quaternion();
const _scale = /*@__PURE__*/ new Vector3();

export class Camera extends Object3D {

	override get isCamera(): boolean { return true; }

	matrixWorldInverse: Matrix4;
	projectionMatrix: Matrix4;
	projectionMatrixInverse: Matrix4;
	coordinateSystem: number;
	_reversedDepth: boolean;

	constructor() {

		super();

		this.type = 'Camera';

		this.matrixWorldInverse = new Matrix4();

		this.projectionMatrix = new Matrix4();
		this.projectionMatrixInverse = new Matrix4();

		this.coordinateSystem = WebGLCoordinateSystem;

		this._reversedDepth = false;

	}

	get reversedDepth(): boolean {

		return this._reversedDepth;

	}

	override copy(source: Camera, recursive?: boolean): Camera {

		super.copy( source, recursive );

		this.matrixWorldInverse.copy( source.matrixWorldInverse );

		this.projectionMatrix.copy( source.projectionMatrix );
		this.projectionMatrixInverse.copy( source.projectionMatrixInverse );

		this.coordinateSystem = source.coordinateSystem;

		return this;

	}

	override getWorldDirection(target: Vector3): Vector3 {

		return super.getWorldDirection( target ).negate();

	}

	override updateMatrixWorld(force?: boolean): void {

		super.updateMatrixWorld( force );

		// exclude scale from view matrix to be glTF conform

		this.matrixWorld.decompose( _position, _quaternion, _scale );

		if ( _scale.x === 1 && _scale.y === 1 && _scale.z === 1 ) {

			this.matrixWorldInverse.copy( this.matrixWorld ).invert();

		} else {

			this.matrixWorldInverse.compose( _position, _quaternion, _scale.set( 1, 1, 1 ) ).invert();

		}

	}

	override updateWorldMatrix(updateParents: boolean, updateChildren: boolean, force: boolean = false): void {

		super.updateWorldMatrix( updateParents, updateChildren, force );

		// exclude scale from view matrix to be glTF conform

		this.matrixWorld.decompose( _position, _quaternion, _scale );

		if ( _scale.x === 1 && _scale.y === 1 && _scale.z === 1 ) {

			this.matrixWorldInverse.copy( this.matrixWorld ).invert();

		} else {

			this.matrixWorldInverse.compose( _position, _quaternion, _scale.set( 1, 1, 1 ) ).invert();

		}

	}

	override clone(): Camera { // [O11]

		const c = new Camera();
		c.copy( this );
		return c;

	}

}
