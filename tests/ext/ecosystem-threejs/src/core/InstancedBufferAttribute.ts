// Ported to the Typelith subset from three.js r186, src/core/InstancedBufferAttribute.js. MIT, see LICENSE.
import { BufferAttribute } from './BufferAttribute.js';
import type { BufferAttributeJSON } from './BufferAttribute.js';
import type { TypedArray } from '../utils.js';

export interface InstancedBufferAttributeJSON extends BufferAttributeJSON {
	meshPerAttribute: number;
	isInstancedBufferAttribute: boolean;
}

class InstancedBufferAttribute extends BufferAttribute {

	meshPerAttribute: number;

	constructor( array?: TypedArray | number[], itemSize: number = 0, normalized: boolean = false, meshPerAttribute: number = 1 ) {

		super( array, itemSize, normalized );

		this.meshPerAttribute = meshPerAttribute;

	}

	get isInstancedBufferAttribute(): boolean { return true; }

	override copy( source: InstancedBufferAttribute ): InstancedBufferAttribute {

		super.copy( source );

		this.meshPerAttribute = source.meshPerAttribute;

		return this;

	}

	override toJSON(): InstancedBufferAttributeJSON {

		const data = super.toJSON();

		return {
			itemSize: data.itemSize,
			type: data.type,
			array: data.array,
			normalized: data.normalized,
			name: data.name,
			usage: data.usage,
			gpuType: data.gpuType,
			meshPerAttribute: this.meshPerAttribute,
			isInstancedBufferAttribute: true
		};

	}

}

export { InstancedBufferAttribute };
