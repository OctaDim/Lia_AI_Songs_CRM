import { visibleUploadMessage } from "./materials.js";

const MEBIBYTE = 1024 * 1024;
const DOWNLOAD_LIMIT = 20 * MEBIBYTE;
// Bound the bytes held for one request. Stored file IDs do not use this budget.
const UPLOAD_BUDGET = 40 * MEBIBYTE;
const ALBUM_LIMIT = 10;
const FILE_METHODS = { photo: "sendPhoto", video: "sendVideo", document: "sendDocument" };

export function missingSummary(error) {
  return error.code === 400 && /message to reply not found|reply message not found/i.test(error.description ?? "");
}

function formatRejected(error) {
  return error.code === 413 || error.code === 415 || error.code === 404
    || (error.code === 400 && !missingSummary(error) && !/chat not found|blocked|forbidden/i.test(error.description ?? ""));
}

async function asDocument(api, makeFile, file, index) {
  if (file.kind === "document") return { type: "document", media: file.fileId, bytes: 0 };
  if (makeFile && !(file.size > DOWNLOAD_LIMIT)) {
    try {
      const bytes = await api.getFileContent(file.fileId);
      if (bytes?.byteLength > 0 && bytes.byteLength <= DOWNLOAD_LIMIT) {
        const type = file.mimeType ?? (file.kind === "photo" ? "image/jpeg" : "application/octet-stream");
        const name = file.name ?? `Материал-${index + 1}${file.kind === "photo" ? ".jpg" : type === "video/mp4" ? ".mp4" : ""}`;
        return { type: "document", media: makeFile(bytes, name, type), bytes: bytes.byteLength };
      }
    } catch (error) {
      if (!formatRejected(error)) throw error;
    }
  }
  return { type: file.kind, media: file.fileId, bytes: 0 };
}

function richMarkup({ type }, id) {
  if (type === "photo") return `<img src="tg://photo?id=${id}"/>`;
  if (type === "video") return `<video src="tg://video?id=${id}"></video>`;
  return `<tg-document src="tg://document?id=${id}"></tg-document>`;
}

function escapedCaption(caption) {
  return caption.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\n", "<br>");
}

function fileCaption(label, caption) {
  return [...(caption ? `${label}\n${caption}` : label)].slice(0, 1024).join("");
}

export async function restoreUploadPart({ api, ship, order, offset, groupSize }) {
  const { files, clipUploads } = order.data;
  const first = files[offset];
  if (visibleUploadMessage(first) != null) return { count: 1, messages: [] };
  const album = clipUploads?.find((upload) => upload.id.startsWith("album:")
    && upload.members.some((member) => member.source === first.source));
  const sources = new Set(album?.members.map(({ source }) => source));
  const group = [first];
  for (const file of files.slice(offset + 1, offset + (groupSize ?? ALBUM_LIMIT))) {
    if (!sources.has(file.source) || visibleUploadMessage(file) != null
      || (file.kind === "document") !== (first.kind === "document")) break;
    group.push(file);
  }
  const target = { chat_id: order.client_id };
  if (group.length > 1) {
    const media = group.map(({ kind, fileId, caption }) => ({ type: kind, media: fileId, ...(caption && { caption }) }));
    try {
      const messages = await ship(() => api.sendMediaGroup({ ...target, media }));
      return { count: group.length, messages };
    } catch (error) {
      if (!formatRejected(error)) throw error;
      return { count: 0, messages: [], groupSize: 1 };
    }
  }
  const { kind, fileId, caption } = first;
  try {
    const message = await ship(() => api[FILE_METHODS[kind]]({ ...target, [kind]: fileId, ...(caption && { caption }) }));
    return { count: 1, messages: [message] };
  } catch (error) {
    if (!formatRejected(error)) throw error;
    return { count: 1, messages: [], unavailable: true };
  }
}

export async function sendMaterialPart({ api, ship, makeFile, order, chatId, summaryId, offset, groupSize, preview = false }) {
  const files = order.data.files;
  const caption = `Материалы к заявке №${order.id}${offset ? ` • с файла ${offset + 1}` : ""}`;
  const target = { chat_id: chatId, ...(summaryId != null && { reply_parameters: { message_id: summaryId } }) };
  const rich = groupSize == null;
  const limit = rich ? 50 : groupSize;
  const media = [];
  let uploadBytes = 0;

  for (const [index, file] of files.slice(offset, offset + limit).entries()) {
    if (uploadBytes && file.kind !== "document" && Number.isSafeInteger(file.size)
        && file.size <= DOWNLOAD_LIMIT && uploadBytes + file.size > UPLOAD_BUDGET) break;
    const item = await asDocument(api, makeFile, file, offset + index);
    if (media.length && (uploadBytes + item.bytes > UPLOAD_BUDGET || (!rich && item.type !== media[0].type))) break;
    const { bytes, ...fields } = item;
    media.push(fields);
    uploadBytes += bytes;
  }

  if (rich) {
    const items = media.map((item, index) => ({ id: `material_${index}`, media: item }));
    const body = items.map(({ id, media: item }, index) => {
      const markup = richMarkup(item, id);
      const original = files[offset + index].caption;
      return original ? `<figure>${markup}<figcaption>${escapedCaption(original)}</figcaption></figure>` : markup;
    });
    const html = `<p>${caption}</p>${body.join("")}`;
    try {
      const message = await ship(() => api.sendRichMessage({ ...target, rich_message: { html, media: items } }));
      return { count: media.length, messages: [message], groupSize };
    } catch (error) {
      if (!formatRejected(error)) throw error;
      return { count: 0, messages: [], groupSize: ALBUM_LIMIT };
    }
  }

  if (media.length > 1) {
    try {
      const group = media.map((item, index) => {
        const original = files[offset + index].caption;
        const label = index === 0 ? fileCaption(caption, original) : original;
        return label ? { ...item, caption: label } : item;
      });
      const messages = await ship(() => api.sendMediaGroup({ ...target, media: group }));
      return { count: media.length, messages, groupSize };
    } catch (error) {
      if (!formatRejected(error)) throw error;
      return { count: 0, messages: [], groupSize: Math.max(1, Math.floor(media.length / 2)) };
    }
  }

  const [{ type, media: value }] = media;
  const file = files[offset];
  const label = fileCaption(caption, file.caption);
  let message;
  try {
    message = await ship(() => api[FILE_METHODS[type]]({ ...target, [type]: value, caption: label }));
  } catch (error) {
    if (!formatRejected(error)) throw error;
    if (type !== file.kind) {
      try {
        message = await ship(() => api[FILE_METHODS[file.kind]]({
          ...target, [file.kind]: file.fileId, caption: label,
        }));
      } catch (nativeError) {
        if (!formatRejected(nativeError)) throw nativeError;
      }
    }
    if (!message && !file.sourceRemoved) {
      try {
        message = await ship(() => api.copyMessage({
          ...target, from_chat_id: order.client_id, message_id: file.source, caption: label,
        }));
      } catch (copyError) {
        if (!formatRejected(copyError)) throw copyError;
      }
    }
    if (!message) {
      if (preview) return { unavailable: true };
      message = await ship(() => api.sendMessage({
        ...target, text: `${caption}. Не удалось доставить файл №${offset + 1}. Попросите клиента отправить его повторно.`,
      }));
    }
  }
  return { count: 1, messages: [message], groupSize };
}
