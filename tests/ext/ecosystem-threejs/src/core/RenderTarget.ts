// Ported to the Typelith subset from three.js r186, src/core/RenderTarget.js. MIT, see LICENSE.
import { EventDispatcher, ThreeEvent } from './EventDispatcher.js';
import { Texture } from '../textures/Texture.js';
import type { TextureValues } from '../textures/Texture.js';
import { LinearFilter } from '../constants.js';
import { Vector4 } from '../math/Vector4.js';
import { TextureSource } from '../textures/TextureSource.js';
import type { TextureImage } from '../textures/TextureSource.js';

export interface RenderTargetOptions extends TextureValues {
	depthBuffer?: boolean;
	stencilBuffer?: boolean;
	resolveColorBuffer?: boolean;
	resolveDepthBuffer?: boolean;
	resolveStencilBuffer?: boolean;
	storeMultisampledColorBuffer?: boolean;
	storeMultisampledDepthBuffer?: boolean;
	storeMultisampledStencilBuffer?: boolean;
	depthTexture?: Texture | null;
	samples?: number;
	count?: number;
	depth?: number;
	multiview?: boolean;
	useArrayDepthTexture?: boolean;
}

function or<T>( v: T | undefined, d: T ): T {

	return v !== undefined ? v : d;

}

class RenderTarget extends EventDispatcher {

	width: number;
	height: number;
	depth: number;
	scissor: Vector4;
	scissorTest: boolean = false;
	viewport: Vector4;
	textures: Texture[] = [];
	depthBuffer: boolean;
	stencilBuffer: boolean;
	resolveColorBuffer: boolean;
	resolveDepthBuffer: boolean;
	resolveStencilBuffer: boolean;
	storeMultisampledColorBuffer: boolean;
	storeMultisampledDepthBuffer: boolean;
	storeMultisampledStencilBuffer: boolean;
	_depthTexture: Texture | null = null;
	samples: number;
	multiview: boolean;
	useArrayDepthTexture: boolean;

	constructor( width: number = 1, height: number = 1, options: RenderTargetOptions = {} ) {

		super();

		const depth = or( options.depth, 1 );

		this.width = width;
		this.height = height;
		this.depth = depth;

		this.scissor = new Vector4( 0, 0, width, height );

		this.viewport = new Vector4( 0, 0, width, height );

		const image: TextureImage = { width: width, height: height, depth: depth };

		const texture = new Texture( image );

		const count = or( options.count, 1 );

		for ( let i = 0; i < count; i ++ ) {

			const t = texture.clone();
			t.isRenderTargetTexture = true;
			t.renderTarget = this;
			this.textures.push( t );

		}

		this._setTextureOptions( options );

		this.depthBuffer = or( options.depthBuffer, true );
		this.stencilBuffer = or( options.stencilBuffer, false );

		this.resolveColorBuffer = or( options.resolveColorBuffer, true );
		this.resolveDepthBuffer = or( options.resolveDepthBuffer, true );
		this.resolveStencilBuffer = or( options.resolveStencilBuffer, true );

		this.storeMultisampledColorBuffer = or( options.storeMultisampledColorBuffer, true );
		this.storeMultisampledDepthBuffer = or( options.storeMultisampledDepthBuffer, true );
		this.storeMultisampledStencilBuffer = or( options.storeMultisampledStencilBuffer, true );

		this.depthTexture = or( options.depthTexture, null );

		this.samples = or( options.samples, 0 );

		this.multiview = or( options.multiview, false );

		this.useArrayDepthTexture = or( options.useArrayDepthTexture, false );

	}

	get isRenderTarget(): boolean { return true; }

	_setTextureOptions( options: TextureValues = {} ): void {

		const values: TextureValues = {
			minFilter: LinearFilter,
			generateMipmaps: false,
			flipY: false,
			internalFormat: null
		};

		if ( options.mapping !== undefined ) values.mapping = options.mapping;
		if ( options.wrapS !== undefined ) values.wrapS = options.wrapS;
		if ( options.wrapT !== undefined ) values.wrapT = options.wrapT;
		if ( options.wrapR !== undefined ) values.wrapR = options.wrapR;
		if ( options.magFilter !== undefined ) values.magFilter = options.magFilter;
		if ( options.minFilter !== undefined ) values.minFilter = options.minFilter;
		if ( options.format !== undefined ) values.format = options.format;
		if ( options.type !== undefined ) values.type = options.type;
		if ( options.anisotropy !== undefined ) values.anisotropy = options.anisotropy;
		if ( options.colorSpace !== undefined ) values.colorSpace = options.colorSpace;
		if ( options.flipY !== undefined ) values.flipY = options.flipY;
		if ( options.generateMipmaps !== undefined ) values.generateMipmaps = options.generateMipmaps;
		if ( options.internalFormat !== undefined ) values.internalFormat = options.internalFormat;

		for ( let i = 0; i < this.textures.length; i ++ ) {

			const texture = this.textures[ i ]!;
			texture.setValues( values );

		}

	}

	get texture(): Texture {

		return this.textures[ 0 ]!;

	}

	set texture( value: Texture ) {

		this.textures[ 0 ] = value;

	}

	set depthTexture( current: Texture | null ) {

		if ( this._depthTexture !== null && this._depthTexture.renderTarget === this ) this._depthTexture.renderTarget = null;
		if ( current !== null && current.renderTarget === null ) current.renderTarget = this;

		this._depthTexture = current;

	}

	get depthTexture(): Texture | null {

		return this._depthTexture;

	}

	setSize( width: number, height: number, depth: number = 1 ): void {

		if ( this.width !== width || this.height !== height || this.depth !== depth ) {

			this.width = width;
			this.height = height;
			this.depth = depth;

			for ( let i = 0, il = this.textures.length; i < il; i ++ ) {

				const texture = this.textures[ i ]!;
				const image = texture.image!;

				image.width = width;
				image.height = height;
				image.depth = depth;

				if ( texture.isData3DTexture !== true ) { // Fix for #31693

					// TODO: Reconsider setting isArrayTexture flag here and in the ctor of Texture.
					// Maybe a method `isArrayTexture()` or just a getter could replace a flag since
					// both are evaluated on each call?

					texture.isArrayTexture = depth > 1;

				}

			}

			this.dispose();

		}

		this.viewport.set( 0, 0, width, height );
		this.scissor.set( 0, 0, width, height );

	}

	clone(): RenderTarget {

		return new RenderTarget().copy( this );

	}

	copy( source: RenderTarget ): RenderTarget {

		this.width = source.width;
		this.height = source.height;
		this.depth = source.depth;

		this.scissor.copy( source.scissor );
		this.scissorTest = source.scissorTest;

		this.viewport.copy( source.viewport );

		this.textures.length = 0;

		for ( let i = 0, il = source.textures.length; i < il; i ++ ) {

			const st = source.textures[ i ]!;
			const t = st.clone();
			t.isRenderTargetTexture = true;
			t.renderTarget = this;

			// ensure image object is not shared, see #20328
			const si = st.image;
			let image: TextureImage | null = null;

			if ( si !== null ) {

				image = { width: si.width, height: si.height };
				if ( si.depth !== undefined ) image.depth = si.depth;
				if ( si.data !== undefined ) image.data = si.data;

			}

			t.source = new TextureSource( image );

			this.textures.push( t );

		}

		this.depthBuffer = source.depthBuffer;
		this.stencilBuffer = source.stencilBuffer;

		this.resolveColorBuffer = source.resolveColorBuffer;
		this.resolveDepthBuffer = source.resolveDepthBuffer;
		this.resolveStencilBuffer = source.resolveStencilBuffer;

		this.storeMultisampledColorBuffer = source.storeMultisampledColorBuffer;
		this.storeMultisampledDepthBuffer = source.storeMultisampledDepthBuffer;
		this.storeMultisampledStencilBuffer = source.storeMultisampledStencilBuffer;

		const sd = source.depthTexture;

		if ( sd !== null ) {

			if ( sd.renderTarget === source ) {

				const depthTexture = sd.clone();
				depthTexture.renderTarget = null;
				this.depthTexture = depthTexture;

			} else {

				this.depthTexture = sd;

			}

		}

		this.samples = source.samples;
		this.multiview = source.multiview;
		this.useArrayDepthTexture = source.useArrayDepthTexture;

		return this;

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

}

export { RenderTarget };
