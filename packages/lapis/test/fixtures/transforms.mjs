// Transform strings with one that means the same, or null where both the macro and the native run time refuse it.
export const TRANSFORMS = [
  [' none ', 'translateX(0) translateY(0) rotate(0) scale(1)'],
  ['none', 'translateX(0) translateY(0) rotate(0) scale(1)'],
  ['  translateX( 1px )  rotateZ(-2deg) ', 'translateX(1px) rotate(-2deg)'],
  ['scale(+1.5)', 'scale(1.5)'],
  ['scaleX(.5)scaleY(2)', 'scaleX(0.5) scaleY(2)'],
  ['translateX(1px) none', null],
  ['translateX(1px) x', null],
  ['translateX(1px', null],
  ['skewX(3deg)', null],
  ['scale(2px)', null],
  ['rotate(1e)', null],
];
