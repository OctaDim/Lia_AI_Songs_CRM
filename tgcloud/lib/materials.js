const VIDEO_EXTENSION = /\.(mp4|mov|avi|mkv|webm|m4v|mts)$/i;

export const MATERIAL_LIMITS = { photosAndDocuments: 40, videos: 10, total: 50 };
export const MATERIAL_LIMIT_TEXT = "До 40 фото и документов, до 10 видео, всего до 50 файлов.";

export function visibleUploadMessage(file) {
  return file.restoredMessageId ?? (file.sourceRemoved ? null : file.source);
}

export function isVideo(file) {
  return file.kind === "video" || (file.kind === "document" && (
    file.media === "video" || /^video\//i.test(file.mimeType ?? "") || VIDEO_EXTENSION.test(file.name ?? "")
  ));
}

export function attachment(message) {
  const photo = Array.isArray(message.photo) ? message.photo.at(-1) : undefined;
  const kind = photo ? "photo" : message.video ? "video" : "document";
  const item = photo ?? message.video ?? message.document;
  if (typeof item?.file_id !== "string" || !item.file_id) return null;
  const file = { kind, fileId: item.file_id };
  if (typeof item.file_name === "string") file.name = item.file_name;
  if (typeof item.mime_type === "string") file.mimeType = item.mime_type;
  if (Number.isSafeInteger(item.file_size) && item.file_size >= 0) file.size = item.file_size;
  file.media = isVideo(file) ? "video" : kind === "photo" ? "image" : "document";
  return file;
}

export function materialCounts(files) {
  const videos = files.filter(isVideo).length;
  return { photosAndDocuments: files.length - videos, videos, total: files.length };
}

export function exceedsMaterialLimits(files) {
  const { photosAndDocuments, videos, total } = materialCounts(files);
  return total > MATERIAL_LIMITS.total || photosAndDocuments > MATERIAL_LIMITS.photosAndDocuments
    || videos > MATERIAL_LIMITS.videos;
}
