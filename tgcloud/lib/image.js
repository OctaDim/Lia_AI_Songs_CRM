export function decodeBase64Image(base64) {
  // The Serverless sandbox does not provide a file system or Node's Buffer.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const encoded = base64.replace(/\s/g, "");
  const padding = encoded.endsWith("==") ? 2 : Number(encoded.endsWith("="));
  const imageBytes = new Uint8Array(encoded.length / 4 * 3 - padding);

  for (let i = 0, offset = 0; i < encoded.length; i += 4, offset += 3) {
    const firstValue = alphabet.indexOf(encoded[i]);
    const secondValue = alphabet.indexOf(encoded[i + 1]);
    const thirdValue = Math.max(0, alphabet.indexOf(encoded[i + 2]));
    const fourthValue = Math.max(0, alphabet.indexOf(encoded[i + 3]));
    imageBytes[offset] = (firstValue << 2) | (secondValue >> 4);
    if (offset + 1 < imageBytes.length) imageBytes[offset + 1] = (secondValue << 4) | (thirdValue >> 2);
    if (offset + 2 < imageBytes.length) imageBytes[offset + 2] = (thirdValue << 6) | fourthValue;
  }

  return imageBytes;
}
