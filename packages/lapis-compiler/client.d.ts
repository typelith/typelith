// Types of the collection module: a Vite app references them in tsconfig types or a .d.ts with
// `/// <reference types="@lapisui/compiler/client" />` (like vite/client). Native builds register collections in the program and do not use this.
// Collection constants: the macro names them by content (S_… styles, I_… icons, K_… keyframes), values are numbers; named exports with generated names, so no members are declared (the macro emits `import * as c`).
declare module 'virtual:lapisui/styles';
declare module 'virtual:lapisui/styles.css' {}

// Static imports produce string URIs on both hosts.
declare module '*.png' { const asset: string; export default asset; }
declare module '*.jpg' { const asset: string; export default asset; }
declare module '*.jpeg' { const asset: string; export default asset; }
declare module '*.webp' { const asset: string; export default asset; }
declare module '*.gif' { const asset: string; export default asset; }
declare module '*.ttf' { const asset: string; export default asset; }
declare module '*.otf' { const asset: string; export default asset; }
declare module '*.ttc' { const asset: string; export default asset; }
declare module '*.woff2' { const asset: string; export default asset; }
declare module '*.woff' { const asset: string; export default asset; }
declare module '*.svg' { const asset: string; export default asset; }
declare module '*.avif' { const asset: string; export default asset; }
declare module '*.db' { const asset: string; export default asset; }
declare module '*.sqlite' { const asset: string; export default asset; }
declare module '*.bin' { const asset: string; export default asset; }
declare module '*.txt' { const asset: string; export default asset; }
declare module '*.wasm' { const asset: string; export default asset; }
declare module '*.mp3' { const asset: string; export default asset; }
declare module '*.wav' { const asset: string; export default asset; }
declare module '*.mp4' { const asset: string; export default asset; }
