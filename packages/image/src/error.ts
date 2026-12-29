/** ERR_IMAGE_TYPE: not a PNG, JPEG, WebP or GIF. ERR_IMAGE_SIZE: more pixels or bytes than one image may use.
 *  ERR_IMAGE_DATA: damaged or cut off. */
export type ImageErrorCode = "ERR_IMAGE_TYPE" | "ERR_IMAGE_SIZE" | "ERR_IMAGE_DATA";

/** Why an image was refused. `code` is for programs, `message` says what to do. */
export class ImageError extends Error {
  readonly code: ImageErrorCode;
  constructor(code: ImageErrorCode, message: string) {
    super(message);
    this.name = "ImageError";
    this.code = code;
  }
}
