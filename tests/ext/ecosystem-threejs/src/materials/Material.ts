// Ported to the Typelith subset from three.js r186. MIT, see LICENSE.
import { EventDispatcher, ThreeEvent } from '../core/EventDispatcher.js';
import { FrontSide } from '../constants.js';
import { generateUUID } from '../math/MathUtils.js';
import { Color } from '../math/Color.js';

let _materialId = 0;

export class Material extends EventDispatcher {

	readonly id: number;
	uuid: string = generateUUID();
	name: string = '';
	type: string = 'Material';
	side: number = FrontSide;
	opacity: number = 1;
	transparent: boolean = false;
	visible: boolean = true;
	version: number = 0;

	constructor() {

		super();

		this.id = _materialId ++;

	}

	get isMaterial(): boolean { return true; }

	get needsUpdate(): boolean { return false; }

	set needsUpdate( value: boolean ) {

		if ( value === true ) this.version ++;

	}

	dispose(): void {

		this.dispatchEvent( new ThreeEvent( 'dispose' ) );

	}

}

export class MeshBasicMaterial extends Material {

	color: Color = new Color( 0xffffff );

	constructor() {

		super();

		this.type = 'MeshBasicMaterial';

	}

	get isMeshBasicMaterial(): boolean { return true; }

}

export class LineBasicMaterial extends Material {

	color: Color = new Color( 0xffffff );
	linewidth: number = 1;

	constructor() {

		super();

		this.type = 'LineBasicMaterial';

	}

	get isLineBasicMaterial(): boolean { return true; }

}

export class PointsMaterial extends Material {

	color: Color = new Color( 0xffffff );
	size: number = 1;
	sizeAttenuation: boolean = true;

	constructor() {

		super();

		this.type = 'PointsMaterial';

	}

	get isPointsMaterial(): boolean { return true; }

}

export class SpriteMaterial extends Material {

	color: Color = new Color( 0xffffff );
	rotation: number = 0;
	sizeAttenuation: boolean = true;

	constructor() {

		super();

		this.type = 'SpriteMaterial';
		this.transparent = true;

	}

	get isSpriteMaterial(): boolean { return true; }

}
