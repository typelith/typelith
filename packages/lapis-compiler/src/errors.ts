/** Macro expansion error: `file:line:column: message` (position in the original source). */
export class TransformError extends Error {}
/** Error of the collection emitter (an entry usable on the other target only, constant name clash): also a TransformError, handled by hosts the same way. */
export class CollectionError extends TransformError {}
