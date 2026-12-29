// Ported to the Typelith subset from three.js r186, src/core/UniformsGroup.js. MIT, see LICENSE.
import { EventDispatcher, ThreeEvent } from './EventDispatcher.js';
import { StaticDrawUsage } from '../constants.js';
import type { Uniform } from './Uniform.js';

let _id = 0;

class UniformsGroup extends EventDispatcher {

	readonly id: number;
	name: string = '';
	usage: number = StaticDrawUsage;
	uniforms: ( Uniform | Uniform[] )[] = [];

	constructor() {

		super();

		this.id = _id ++;

	}

	get isUniformsGroup(): boolean { return true; }

	add( uniform: Uniform | Uniform[] ): UniformsGroup {

		this.uniforms.push( uniform );

		return this;

	}

	remove( uniform: Uniform | Uniform[] ): UniformsGroup {

		const index = this.uniforms.indexOf( uniform );

		if ( index !== - 1 ) this.uniforms.splice( index, 1 );

		return this;

	}

	setName( name: string ): UniformsGroup {

		this.name = name;

		return this;

	}

	setUsage( value: number ): UniformsGroup {

		this.usage = value;

		return this;

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

	copy( source: UniformsGroup ): UniformsGroup {

		this.name = source.name;
		this.usage = source.usage;

		const uniformsSource = source.uniforms;

		this.uniforms.length = 0;

		for ( let i = 0, l = uniformsSource.length; i < l; i ++ ) {

			const u = uniformsSource[ i ]!;
			const uniforms = Array.isArray( u ) ? u : [ u ];

			for ( let j = 0; j < uniforms.length; j ++ ) {

				this.uniforms.push( uniforms[ j ]!.clone() );

			}

		}

		return this;

	}

	clone(): UniformsGroup {

		return new UniformsGroup().copy( this );

	}

}

export { UniformsGroup };
