// Ported to the Typelith subset from three.js r186, src/textures/Texture.js. MIT, see LICENSE.
import { EventDispatcher, ThreeEvent } from '../core/EventDispatcher.js';
import {
	MirroredRepeatWrapping,
	ClampToEdgeWrapping,
	RepeatWrapping,
	UnsignedByteType,
	RGBAFormat,
	LinearMipmapLinearFilter,
	LinearFilter,
	UVMapping,
	NoColorSpace,
} from '../constants.js';
import { generateUUID } from '../math/MathUtils.js';
import { Vector2 } from '../math/Vector2.js';
import { Vector3 } from '../math/Vector3.js';
import { Matrix3 } from '../math/Matrix3.js';
import { TextureSource } from './TextureSource.js';
import type { TextureImage } from './TextureSource.js';
import type { UpdateRange } from '../core/BufferAttribute.js';
import type { RenderTarget } from '../core/RenderTarget.js';
import { warn } from '../utils.js';

let _textureId = 0;

const _tempVec3 = /*@__PURE__*/ new Vector3();

export interface TextureValues {
	mapping?: number;
	wrapS?: number;
	wrapT?: number;
	wrapR?: number;
	magFilter?: number;
	minFilter?: number;
	format?: number;
	type?: number;
	anisotropy?: number;
	colorSpace?: string;
	flipY?: boolean;
	generateMipmaps?: boolean;
	internalFormat?: string | null;
}

class Texture extends EventDispatcher {

	static DEFAULT_IMAGE: TextureImage | null = null;
	static DEFAULT_MAPPING: number = UVMapping;
	static DEFAULT_ANISOTROPY: number = 1;

	readonly id: number;
	uuid: string = generateUUID();
	name: string = '';
	source: TextureSource;
	mipmaps: TextureImage[] = [];
	mapping: number;
	channel: number = 0;
	wrapS: number;
	wrapT: number;
	magFilter: number;
	minFilter: number;
	anisotropy: number;
	format: number;
	internalFormat: string | null = null;
	type: number;
	offset: Vector2 = new Vector2( 0, 0 );
	repeat: Vector2 = new Vector2( 1, 1 );
	center: Vector2 = new Vector2( 0, 0 );
	rotation: number = 0;
	matrixAutoUpdate: boolean = true;
	matrix: Matrix3 = new Matrix3();
	generateMipmaps: boolean = true;
	premultiplyAlpha: boolean = false;
	flipY: boolean = true;
	unpackAlignment: number = 4;	// valid values: 1, 2, 4, 8 (see http://www.khronos.org/opengles/sdk/docs/man/xhtml/glPixelStorei.xml)
	colorSpace: string;
	userData: Map<string, unknown> = new Map();
	updateRanges: UpdateRange[] = [];
	version: number = 0;
	onUpdate: ( ( texture: Texture ) => void ) | null = null;
	renderTarget: RenderTarget | null = null;
	isRenderTargetTexture: boolean = false;
	isArrayTexture: boolean;
	pmremVersion: number = 0;
	normalized: boolean = false;

	constructor( image: TextureImage | null = Texture.DEFAULT_IMAGE, mapping: number = Texture.DEFAULT_MAPPING, wrapS: number = ClampToEdgeWrapping, wrapT: number = ClampToEdgeWrapping, magFilter: number = LinearFilter, minFilter: number = LinearMipmapLinearFilter, format: number = RGBAFormat, type: number = UnsignedByteType, anisotropy: number = Texture.DEFAULT_ANISOTROPY, colorSpace: string = NoColorSpace ) {

		super();

		this.id = _textureId ++;

		this.source = new TextureSource( image );

		this.mapping = mapping;

		this.wrapS = wrapS;
		this.wrapT = wrapT;

		this.magFilter = magFilter;
		this.minFilter = minFilter;

		this.anisotropy = anisotropy;

		this.format = format;
		this.type = type;

		this.colorSpace = colorSpace;

		this.isArrayTexture = image !== null && image.depth !== undefined && image.depth > 1 ? true : false;

	}

	get isTexture(): boolean { return true; }

	get isData3DTexture(): boolean { return false; }

	get width(): number {

		return this.source.getSize( _tempVec3 ).x;

	}

	get height(): number {

		return this.source.getSize( _tempVec3 ).y;

	}

	get depth(): number {

		return this.source.getSize( _tempVec3 ).z;

	}

	get image(): TextureImage | null {

		return this.source.data;

	}

	set image( value: TextureImage | null ) {

		this.source.data = value;

	}

	updateMatrix(): void {

		this.matrix.setUvTransform( this.offset.x, this.offset.y, this.repeat.x, this.repeat.y, this.rotation, this.center.x, this.center.y );

	}

	addUpdateRange( start: number, count: number ): void {

		this.updateRanges.push( { start, count } );

	}

	clearUpdateRanges(): void {

		this.updateRanges.length = 0;

	}

	clone(): Texture {

		return new Texture().copy( this );

	}

	copy( source: Texture ): Texture {

		this.name = source.name;

		this.source = source.source;
		this.mipmaps = source.mipmaps.slice( 0 );

		this.mapping = source.mapping;
		this.channel = source.channel;

		this.wrapS = source.wrapS;
		this.wrapT = source.wrapT;

		this.magFilter = source.magFilter;
		this.minFilter = source.minFilter;

		this.anisotropy = source.anisotropy;

		this.format = source.format;
		this.internalFormat = source.internalFormat;
		this.type = source.type;
		this.normalized = source.normalized;

		this.offset.copy( source.offset );
		this.repeat.copy( source.repeat );
		this.center.copy( source.center );
		this.rotation = source.rotation;

		this.matrixAutoUpdate = source.matrixAutoUpdate;
		this.matrix.copy( source.matrix );

		this.generateMipmaps = source.generateMipmaps;
		this.premultiplyAlpha = source.premultiplyAlpha;
		this.flipY = source.flipY;
		this.unpackAlignment = source.unpackAlignment;
		this.colorSpace = source.colorSpace;

		this.renderTarget = source.renderTarget;
		this.isRenderTargetTexture = source.isRenderTargetTexture;
		this.isArrayTexture = source.isArrayTexture;

		this.userData = new Map( source.userData );

		this.needsUpdate = true;

		return this;

	}

	// [X1]
	setValues( values: TextureValues ): void {

		if ( values.mapping !== undefined ) this.mapping = values.mapping;
		if ( values.wrapS !== undefined ) this.wrapS = values.wrapS;
		if ( values.wrapT !== undefined ) this.wrapT = values.wrapT;
		if ( values.wrapR !== undefined ) this._setWrapR( values.wrapR );
		if ( values.magFilter !== undefined ) this.magFilter = values.magFilter;
		if ( values.minFilter !== undefined ) this.minFilter = values.minFilter;
		if ( values.format !== undefined ) this.format = values.format;
		if ( values.type !== undefined ) this.type = values.type;
		if ( values.anisotropy !== undefined ) this.anisotropy = values.anisotropy;
		if ( values.colorSpace !== undefined ) this.colorSpace = values.colorSpace;
		if ( values.flipY !== undefined ) this.flipY = values.flipY;
		if ( values.generateMipmaps !== undefined ) this.generateMipmaps = values.generateMipmaps;
		if ( values.internalFormat !== undefined ) this.internalFormat = values.internalFormat;

	}

	_setWrapR( value: number ): void {

		warn( "Texture.setValues(): property 'wrapR' does not exist." );

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

	transformUv( uv: Vector2 ): Vector2 {

		if ( this.mapping !== UVMapping ) return uv;

		uv.applyMatrix3( this.matrix );

		if ( uv.x < 0 || uv.x > 1 ) {

			switch ( this.wrapS ) {

				case RepeatWrapping:

					uv.x = uv.x - Math.floor( uv.x );
					break;

				case ClampToEdgeWrapping:

					uv.x = uv.x < 0 ? 0 : 1;
					break;

				case MirroredRepeatWrapping:

					if ( Math.abs( Math.floor( uv.x ) % 2 ) === 1 ) {

						uv.x = Math.ceil( uv.x ) - uv.x;

					} else {

						uv.x = uv.x - Math.floor( uv.x );

					}

					break;

			}

		}

		if ( uv.y < 0 || uv.y > 1 ) {

			switch ( this.wrapT ) {

				case RepeatWrapping:

					uv.y = uv.y - Math.floor( uv.y );
					break;

				case ClampToEdgeWrapping:

					uv.y = uv.y < 0 ? 0 : 1;
					break;

				case MirroredRepeatWrapping:

					if ( Math.abs( Math.floor( uv.y ) % 2 ) === 1 ) {

						uv.y = Math.ceil( uv.y ) - uv.y;

					} else {

						uv.y = uv.y - Math.floor( uv.y );

					}

					break;

			}

		}

		if ( this.flipY ) {

			uv.y = 1 - uv.y;

		}

		return uv;

	}

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		if ( value === true ) {

			this.version ++;
			this.source.needsUpdate = true;

		}

	}

	get needsPMREMUpdate(): boolean { return false; }

	set needsPMREMUpdate( value: boolean ) {

		if ( value === true ) {

			this.pmremVersion ++;

		}

	}

}

export { Texture };
