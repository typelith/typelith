// Ported to the Typelith subset from three.js r186, src/core/EventDispatcher.js. MIT, see LICENSE.

import type { Object3D } from "./Object3D.js";

export class ThreeEvent {
	type: string;
	target: EventDispatcher | null = null;
	child: Object3D | null = null;
	constructor(type: string) {
		this.type = type;
	}
}

export type Listener = (event: ThreeEvent) => void;

export class EventDispatcher {

	_listeners: Map<string, Listener[]> | undefined = undefined;

	addEventListener(type: string, listener: Listener): void {

		if ( this._listeners === undefined ) this._listeners = new Map();

		const listeners = this._listeners;

		let arr = listeners.get( type );
		if ( arr === undefined ) {

			arr = [];
			listeners.set( type, arr );

		}

		if ( arr.indexOf( listener ) === - 1 ) {

			arr.push( listener );

		}

	}

	hasEventListener(type: string, listener: Listener): boolean {

		const listeners = this._listeners;

		if ( listeners === undefined ) return false;

		const arr = listeners.get( type );
		return arr !== undefined && arr.indexOf( listener ) !== - 1;

	}

	removeEventListener(type: string, listener: Listener): void {

		const listeners = this._listeners;

		if ( listeners === undefined ) return;

		const listenerArray = listeners.get( type );

		if ( listenerArray !== undefined ) {

			const index = listenerArray.indexOf( listener );

			if ( index !== - 1 ) {

				listenerArray.splice( index, 1 );

			}

		}

	}

	dispatchEvent(event: ThreeEvent): void {

		const listeners = this._listeners;

		if ( listeners === undefined ) return;

		const listenerArray = listeners.get( event.type );

		if ( listenerArray !== undefined ) {

			event.target = this;

			// Make a copy, in case listeners are removed while iterating.
			const array = listenerArray.slice( 0 );

			for ( let i = 0, l = array.length; i < l; i ++ ) {

				array[ i ]!( event );

			}

			event.target = null;

		}

	}

}
