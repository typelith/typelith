import { Archive, type ZipReader } from "lith:internal:system";
import { __bytesOf } from "../binary/bytes-util.js";

export interface ZipEntry {
  name: string;
  data: string | Uint8Array;
}

/** Index the central directory once. Entry data and CRC are read on demand. */
export class Zip {
  #reader: ZipReader;
  constructor(bytes: Uint8Array) {
    this.#reader = Archive.openZip(bytes);
  }
  names(): string[] { return this.#reader.names(); }
  read(name: string): Uint8Array { return this.#reader.read(name); }

  static pack(files: ZipEntry[]): Uint8Array {
    const writer = Archive.createZip();
    for (const file of files) writer.add(file.name, __bytesOf(file.data));
    return writer.finish();
  }
}

export interface TarOptions { gzip?: boolean }

export interface TarPackOptions extends TarOptions {
  /** Called once per entry below the root, with a slash-separated relative path.
   * Returning false skips the entry and its descendants. Throwing aborts the output and rejects pack. */
  include?: (relativePath: string) => boolean;
}

/** Pack a directory to a byte stream or extract a stream into a directory. */
export class Tar {
  /** Stream the directory contents, optionally gzipped. For example, `{ include: p => p !== "build" }`
   * skips the entire top-level build directory. A thrown error reaches both the sink and the caller. */
  static async pack(directory: string, output: WritableStream<Uint8Array>, options?: TarPackOptions): Promise<void> {
    const gzip = options?.gzip === true;
    const include = options?.include;
    if (output.locked) throw new TypeError("pipeTo: the WritableStream is locked");
    if (include === undefined) return Archive.packTar(directory, gzip).pipeTo(output);

    const filter = Archive.createTarFilter();
    const controller = new AbortController();
    let active = true;
    try {
      const input = filter.pack(directory, gzip, (path: string): void => {
        if (!active) return;
        try {
          filter.decide(include(path));
        } catch (error) {
          controller.abort(error);
          filter.close();
        }
      });
      await input.pipeTo(output, { signal: controller.signal });
    } catch (error) {
      // A sink can itself reject abort(). Keep the predicate's error in that case.
      if (controller.signal.aborted) throw controller.signal.reason;
      throw error;
    } finally {
      active = false;
      filter.close();
    }
  }
  static unpack(input: ReadableStream<Uint8Array>, directory: string, options?: TarOptions): Promise<void> {
    return input.pipeTo(Archive.unpackTar(directory, options?.gzip === true));
  }
}
