// Ported to the Typelith subset from three.js r186, src/cameras/PerspectiveCamera.js. MIT, see LICENSE.
import { Camera } from './Camera.js';
import { RAD2DEG, DEG2RAD } from '../math/MathUtils.js';
import { Vector2 } from '../math/Vector2.js';
import { Vector3 } from '../math/Vector3.js';

const _v3 = /*@__PURE__*/ new Vector3();
const _minTarget = /*@__PURE__*/ new Vector2();
const _maxTarget = /*@__PURE__*/ new Vector2();

export interface CameraView {
	enabled: boolean;
	fullWidth: number;
	fullHeight: number;
	offsetX: number;
	offsetY: number;
	width: number;
	height: number;
}

export class PerspectiveCamera extends Camera {

	fov: number;
	zoom: number = 1;
	near: number;
	far: number;
	focus: number = 10;
	aspect: number;
	view: CameraView | null = null;
	filmGauge: number = 35;
	filmOffset: number = 0;

	get isPerspectiveCamera(): boolean { return true; }


	constructor( fov: number = 50, aspect: number = 1, near: number = 0.1, far: number = 2000 ) {

		super();

		this.type = 'PerspectiveCamera';

		this.fov = fov;


		this.near = near;

		this.far = far;


		this.aspect = aspect;




		this.updateProjectionMatrix();

	}

	override copy( source: PerspectiveCamera, recursive?: boolean ): PerspectiveCamera {

		super.copy( source, recursive );

		this.fov = source.fov;
		this.zoom = source.zoom;

		this.near = source.near;
		this.far = source.far;
		this.focus = source.focus;

		this.aspect = source.aspect;
		const v = source.view;
		this.view = v === null ? null : { enabled: v.enabled, fullWidth: v.fullWidth, fullHeight: v.fullHeight, offsetX: v.offsetX, offsetY: v.offsetY, width: v.width, height: v.height };

		this.filmGauge = source.filmGauge;
		this.filmOffset = source.filmOffset;

		return this;

	}

	setFocalLength( focalLength: number ): void {

		const vExtentSlope = 0.5 * this.getFilmHeight() / focalLength;

		this.fov = RAD2DEG * 2 * Math.atan( vExtentSlope );
		this.updateProjectionMatrix();

	}

	getFocalLength(): number {

		const vExtentSlope = Math.tan( DEG2RAD * 0.5 * this.fov );

		return 0.5 * this.getFilmHeight() / vExtentSlope;

	}

	getEffectiveFOV(): number {

		return RAD2DEG * 2 * Math.atan(
			Math.tan( DEG2RAD * 0.5 * this.fov ) / this.zoom );

	}

	getFilmWidth(): number {

		// film not completely covered in portrait format (aspect < 1)
		return this.filmGauge * Math.min( this.aspect, 1 );

	}

	getFilmHeight(): number {

		// film not completely covered in landscape format (aspect > 1)
		return this.filmGauge / Math.max( this.aspect, 1 );

	}

	getViewBounds( distance: number, minTarget: Vector2, maxTarget: Vector2 ): void {

		_v3.set( - 1, - 1, 0.5 ).applyMatrix4( this.projectionMatrixInverse );

		minTarget.set( _v3.x, _v3.y ).multiplyScalar( - distance / _v3.z );

		_v3.set( 1, 1, 0.5 ).applyMatrix4( this.projectionMatrixInverse );

		maxTarget.set( _v3.x, _v3.y ).multiplyScalar( - distance / _v3.z );

	}

	getViewSize( distance: number, target: Vector2 ): Vector2 {

		this.getViewBounds( distance, _minTarget, _maxTarget );

		return target.subVectors( _maxTarget, _minTarget );

	}

	setViewOffset( fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number ): void {

		this.aspect = fullWidth / fullHeight;

		this.view = { enabled: true, fullWidth: fullWidth, fullHeight: fullHeight, offsetX: x, offsetY: y, width: width, height: height };

		this.updateProjectionMatrix();

	}

	clearViewOffset(): void {

		if ( this.view !== null ) {

			this.view.enabled = false;

		}

		this.updateProjectionMatrix();

	}

	updateProjectionMatrix(): void {

		const near = this.near;
		let top = near * Math.tan( DEG2RAD * 0.5 * this.fov ) / this.zoom;
		let height = 2 * top;
		let width = this.aspect * height;
		let left = - 0.5 * width;
		const view = this.view;

		if ( view !== null && view.enabled ) {

			const fullWidth = view.fullWidth,
				fullHeight = view.fullHeight;

			left += view.offsetX * width / fullWidth;
			top -= view.offsetY * height / fullHeight;
			width *= view.width / fullWidth;
			height *= view.height / fullHeight;

		}

		const skew = this.filmOffset;
		if ( skew !== 0 ) left += near * skew / this.getFilmWidth();

		this.projectionMatrix.makePerspective( left, left + width, top, top - height, near, this.far, this.coordinateSystem, this.reversedDepth );

		this.projectionMatrixInverse.copy( this.projectionMatrix ).invert();

	}

	override clone(): PerspectiveCamera {

		return new PerspectiveCamera().copy( this );

	}

}
