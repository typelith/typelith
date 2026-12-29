// Ported to the Typelith subset from three.js r186, src/core/InstancedBufferGeometry.js. MIT, see LICENSE.
import { BufferGeometry } from './BufferGeometry.js';
import type { BufferGeometryJSON } from './BufferGeometry.js';

export interface InstancedBufferGeometryJSON extends BufferGeometryJSON {
	instanceCount: number;
	isInstancedBufferGeometry: boolean;
}

class InstancedBufferGeometry extends BufferGeometry {

	instanceCount: number = Infinity;

	constructor() {

		super();

		this.type = 'InstancedBufferGeometry';

	}

	get isInstancedBufferGeometry(): boolean { return true; }

	override copy( source: InstancedBufferGeometry ): InstancedBufferGeometry {

		super.copy( source );

		this.instanceCount = source.instanceCount;

		return this;

	}

	override clone(): InstancedBufferGeometry {

		return new InstancedBufferGeometry().copy( this );

	}

	override toJSON(): InstancedBufferGeometryJSON {

		const data = super.toJSON();

		return {
			metadata: data.metadata!,
			uuid: data.uuid,
			type: data.type,
			name: data.name,
			data: data.data,
			instanceCount: this.instanceCount,
			isInstancedBufferGeometry: true
		};

	}

}

export { InstancedBufferGeometry };
