import { decodeBase64Image } from "./image.js";
import photo from "./clip-hint-photo.js";

export const CLIP_HINT_FILENAME = "lia-clip-attachment-hint.jpg";
export const CLIP_HINT_CONTENT_TYPE = "image/jpeg";

let imageBytes;

export function clipHintImageBytes() {
  imageBytes ??= decodeBase64Image(photo);
  return imageBytes;
}
