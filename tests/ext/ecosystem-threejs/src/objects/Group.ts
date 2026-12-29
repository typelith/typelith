// Ported to the Typelith subset from three.js r186, src/objects/Group.js. MIT, see LICENSE.
import { Object3D } from "../core/Object3D.js";

export class Group extends Object3D {

	get isGroup(): boolean { return true; }

	constructor() {

		super();

		this.type = 'Group';

	}

	override clone(recursive?: boolean): Group { // [O11]

		const g = new Group();
		g.copy( this, recursive );
		return g;

	}

}
