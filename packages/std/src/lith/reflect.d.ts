/**
 * Make a class member reachable through reflection: `Reflect.get / set / has` with a
 * computed key. Without it, reflection only reads plain data fields; writing a field, calling an accessor and taking or calling a method need `@reflect`.
 * The compiler treats an annotated member as having an unknown caller (or writer) of its declared type, so its
 * parameters (or the field) keep the declared type in every build. On Node it does nothing.
 */
export declare function reflect(value: unknown, context: ClassMemberDecoratorContext): void;
