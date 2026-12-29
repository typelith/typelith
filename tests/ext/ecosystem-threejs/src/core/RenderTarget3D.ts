// Ported to the Typelith subset from three.js r186, src/core/RenderTarget3D.js. MIT, see LICENSE.
import { RenderTarget } from './RenderTarget.js';
import type { RenderTargetOptions } from './RenderTarget.js';
import { Data3DTexture } from '../textures/Data3DTexture.js';

class RenderTarget3D extends RenderTarget {

	constructor( width: number = 1, height: number = 1, depth: number = 1, options: RenderTargetOptions = {} ) {

		super( width, height, options );

		this.depth = depth;

		// overwrite attachments with 3D textures

		for ( let i = 0; i < this.textures.length; i ++ ) {

			const texture = new Data3DTexture( null, width, height, depth );
			texture.isRenderTargetTexture = true;
			texture.renderTarget = this;

			this.textures[ i ] = texture;

		}

		this._setTextureOptions( options );

	}

	get isRenderTarget3D(): boolean { return true; }

}

export { RenderTarget3D };
