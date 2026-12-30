import type { Child } from '@lapisui/core';

/** The props type of a component (a styled part takes exactly its primitive's props). */
export type PropsOf<C> = C extends (p: infer P) => Child ? P : never;
