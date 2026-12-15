import { decodeBase64Image } from "../image.js";
import first from "./photo-1.js";
import second from "./photo-2.js";
import third from "./photo-3.js";

export const REVIEW_FILENAME = "lia-songs-review.jpg";
export const REVIEW_CONTENT_TYPE = "image/jpeg";

let imageBytes;

export function reviewImageBytes() {
  imageBytes ??= decodeBase64Image(first + second + third);
  return imageBytes;
}
