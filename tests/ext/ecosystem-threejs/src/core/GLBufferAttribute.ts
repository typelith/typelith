// Ported to the Typelith subset from three.js r186, src/core/GLBufferAttribute.js. MIT, see LICENSE.
class GLBufferAttribute {

	name: string = '';
	buffer: unknown;
	type: number;
	itemSize: number;
	elementSize: number;
	count: number;
	normalized: boolean;
	version: number = 0;

	constructor( buffer?: unknown, type: number = 0, itemSize: number = 0, elementSize: number = 0, count: number = 0, normalized: boolean = false ) {

		this.buffer = buffer;
		this.type = type;
		this.itemSize = itemSize;
		this.elementSize = elementSize;
		this.count = count;
		this.normalized = normalized;

	}

	get isGLBufferAttribute(): boolean { return true; }

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		if ( value === true ) this.version ++;

	}

	setBuffer( buffer: unknown ): GLBufferAttribute {

		this.buffer = buffer;

		return this;

	}

	setType( type: number, elementSize: number ): GLBufferAttribute {

		this.type = type;
		this.elementSize = elementSize;

		return this;

	}

	setItemSize( itemSize: number ): GLBufferAttribute {

		this.itemSize = itemSize;

		return this;

	}

	setCount( count: number ): GLBufferAttribute {

		this.count = count;

		return this;

	}

}

export { GLBufferAttribute };
