/** Static imports are URLs on the Web and asset:// URIs on native hosts. */
export type ImageSource = string | Blob | ImageLoader;

/** Equal keys identify the same encoded picture within a session. */
export interface ImageLoader {
  readonly key: string;
  load(signal: AbortSignal): Promise<Blob>;
}
