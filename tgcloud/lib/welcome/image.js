import first from "./photo-1.js";
import second from "./photo-2.js";
import third from "./photo-3.js";
import { decodeBase64Image } from "../image.js";

export const WELCOME_FILENAME = "lia-songs-welcome.jpg";
export const WELCOME_CONTENT_TYPE = "image/jpeg";

let imageBytes;

export function welcomeImageBytes() {
  imageBytes ??= decodeBase64Image(first + second + third);
  return imageBytes;
}
