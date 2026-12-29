// Ported to the Typelith subset from three.js r186, src/objects/Points.js. MIT, see LICENSE.
import { Sphere } from '../math/Sphere.js';
import { Ray } from '../math/Ray.js';
import { Matrix4 } from '../math/Matrix4.js';
import { Object3D } from '../core/Object3D.js';
import { Vector3 } from '../math/Vector3.js';
import { PointsMaterial } from '../materials/Material.js';
import { BufferGeometry } from '../core/BufferGeometry.js';
import type { Raycaster, Intersection } from '../core/Raycaster.js';
import type { Material } from '../materials/Material.js';

const _inverseMatrix = /*@__PURE__*/ new Matrix4();
const _ray = /*@__PURE__*/ new Ray();
const _sphere = /*@__PURE__*/ new Sphere();
const _position = /*@__PURE__*/ new Vector3();

class Points extends Object3D {

	geometry: BufferGeometry;
	material: Material | Material[] | null;
	morphTargetDictionary: Record<string, number> | undefined = undefined;
	morphTargetInfluences: number[] | undefined = undefined;

	constructor( geometry: BufferGeometry = new BufferGeometry(), material: Material | Material[] | null = new PointsMaterial() ) {

		super();

		this.type = 'Points';

		this.geometry = geometry;
		this.material = material;

		this.updateMorphTargets();

	}

	get isPoints(): boolean { return true; }

	override _geometry(): BufferGeometry | undefined {

		return this.geometry;

	}

	override copy( source: Points, recursive?: boolean ): Points {

		super.copy( source, recursive );

		const sm = source.material;
		this.material = Array.isArray( sm ) ? sm.slice() : sm;
		this.geometry = source.geometry;

		return this;

	}

	override raycast( raycaster: Raycaster, intersects: Intersection[] ): boolean {

		const geometry = this.geometry;
		const matrixWorld = this.matrixWorld;
		const threshold = raycaster.params.Points.threshold;
		const drawRange = geometry.drawRange;

		// Checking boundingSphere distance to ray

		if ( geometry.boundingSphere === null ) geometry.computeBoundingSphere();

		_sphere.copy( geometry.boundingSphere! );
		_sphere.applyMatrix4( matrixWorld );
		_sphere.radius += threshold;

		if ( raycaster.ray.intersectsSphere( _sphere ) === false ) return true;

		//

		_inverseMatrix.copy( matrixWorld ).invert();
		_ray.copy( raycaster.ray ).applyMatrix4( _inverseMatrix );

		const localThreshold = threshold / ( ( this.scale.x + this.scale.y + this.scale.z ) / 3 );
		const localThresholdSq = localThreshold * localThreshold;

		const index = geometry.index;
		const attributes = geometry.attributes;
		const positionAttribute = attributes.position!;

		if ( index !== null ) {

			const start = Math.max( 0, drawRange.start );
			const end = Math.min( index.count, ( drawRange.start + drawRange.count ) );

			for ( let i = start, il = end; i < il; i ++ ) {

				const a = index.getX( i );

				_position.fromBufferAttribute( positionAttribute, a );

				testPoint( _position, a, localThresholdSq, matrixWorld, raycaster, intersects, this );

			}

		} else {

			const start = Math.max( 0, drawRange.start );
			const end = Math.min( positionAttribute.count, ( drawRange.start + drawRange.count ) );

			for ( let i = start, l = end; i < l; i ++ ) {

				_position.fromBufferAttribute( positionAttribute, i );

				testPoint( _position, i, localThresholdSq, matrixWorld, raycaster, intersects, this );

			}

		}


		return true;

	}

	updateMorphTargets(): void {

		const geometry = this.geometry;

		const morphAttributes = geometry.morphAttributes;
		const keys = Object.keys( morphAttributes );

		if ( keys.length > 0 ) {

			const morphAttribute = morphAttributes[ keys[ 0 ]! ];

			if ( morphAttribute !== undefined ) {

				const influences: number[] = [];
				const dictionary: Record<string, number> = {};

				for ( let m = 0, ml = morphAttribute.length; m < ml; m ++ ) {

					const name = morphAttribute[ m ]!.name || String( m );

					influences.push( 0 );
					dictionary[ name ] = m;

				}

				this.morphTargetInfluences = influences;
				this.morphTargetDictionary = dictionary;

			}

		}

	}

}

function testPoint( point: Vector3, index: number, localThresholdSq: number, matrixWorld: Matrix4, raycaster: Raycaster, intersects: Intersection[], object: Points ): void {

	const rayPointDistanceSq = _ray.distanceSqToPoint( point );

	if ( rayPointDistanceSq < localThresholdSq ) {

		const intersectPoint = new Vector3();

		_ray.closestPointToPoint( point, intersectPoint );
		intersectPoint.applyMatrix4( matrixWorld );

		const distance = raycaster.ray.origin.distanceTo( intersectPoint );

		if ( distance < raycaster.near || distance > raycaster.far ) return;

		intersects.push( {

			distance: distance,
			distanceToRay: Math.sqrt( rayPointDistanceSq ),
			point: intersectPoint,
			index: index,
			face: null,
			faceIndex: null,
			barycoord: null,
			object: object

		} );

	}

}

export { Points };
