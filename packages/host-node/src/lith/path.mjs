// lith:path uses POSIX paths by default, with explicit platform variants.
export { basename, delimiter, dirname, extname, format, isAbsolute, join, normalize,
  parse, posix, relative, resolve, sep, win32 } from 'node:path/posix';
export { fileURLToPath, pathToFileURL } from 'node:url';
