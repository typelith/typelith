// Ported to the Typelith subset from three.js r186, src/cameras/OrthographicCamera.js. MIT, see LICENSE.
import { Camera } from './Camera.js';
import type { CameraView } from './PerspectiveCamera.js';

class OrthographicCamera extends Camera {

	zoom: number = 1;
	view: CameraView | null = null;
	left: number;
	right: number;
	top: number;
	bottom: number;
	near: number;
	far: number;

	constructor( left: number = - 1, right: number = 1, top: number = 1, bottom: number = - 1, near: number = 0.1, far: number = 2000 ) {

		super();

		this.type = 'OrthographicCamera';

		this.left = left;
		this.right = right;
		this.top = top;
		this.bottom = bottom;

		this.near = near;
		this.far = far;

		this.updateProjectionMatrix();

	}

	get isOrthographicCamera(): boolean { return true; }

	override copy( source: OrthographicCamera, recursive?: boolean ): OrthographicCamera {

		super.copy( source, recursive );

		this.left = source.left;
		this.right = source.right;
		this.top = source.top;
		this.bottom = source.bottom;
		this.near = source.near;
		this.far = source.far;

		this.zoom = source.zoom;
		const v = source.view;
		this.view = v === null ? null : { enabled: v.enabled, fullWidth: v.fullWidth, fullHeight: v.fullHeight, offsetX: v.offsetX, offsetY: v.offsetY, width: v.width, height: v.height };

		return this;

	}

	setViewOffset( fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number ): void {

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

		const dx = ( this.right - this.left ) / ( 2 * this.zoom );
		const dy = ( this.top - this.bottom ) / ( 2 * this.zoom );
		const cx = ( this.right + this.left ) / 2;
		const cy = ( this.top + this.bottom ) / 2;

		let left = cx - dx;
		let right = cx + dx;
		let top = cy + dy;
		let bottom = cy - dy;

		const view = this.view;

		if ( view !== null && view.enabled ) {

			const scaleW = ( this.right - this.left ) / view.fullWidth / this.zoom;
			const scaleH = ( this.top - this.bottom ) / view.fullHeight / this.zoom;

			left += scaleW * view.offsetX;
			right = left + scaleW * view.width;
			top -= scaleH * view.offsetY;
			bottom = top - scaleH * view.height;

		}

		this.projectionMatrix.makeOrthographic( left, right, top, bottom, this.near, this.far, this.coordinateSystem, this.reversedDepth );

		this.projectionMatrixInverse.copy( this.projectionMatrix ).invert();

	}

	override clone(): OrthographicCamera {

		return new OrthographicCamera().copy( this );

	}

}

export { OrthographicCamera };
