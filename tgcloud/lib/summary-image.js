import { decodeBase64Image } from "./image.js";
import photo from "./summary-photo.js";

export const SUMMARY_FILENAME = "lia-order-summary.jpg";
export const SUMMARY_CONTENT_TYPE = "image/jpeg";

let imageBytes;

export function summaryImageBytes() {
  imageBytes ??= decodeBase64Image(photo);
  return imageBytes;
}
