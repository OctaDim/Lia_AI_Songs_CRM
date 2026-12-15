export class TelegramError extends Error {
  constructor(method, code, description, parameters = {}) {
    super(`${method}: ${code} ${description}`);
    this.code = code;
    this.description = description;
    this.parameters = parameters;
  }
}

function requestBody(params) {
  if (!Object.values(params).some((value) => value instanceof File)) {
    return { body: JSON.stringify(params), headers: { "Content-Type": "application/json" } };
  }
  const body = new FormData();
  for (const [key, value] of Object.entries(params)) {
    const field = value instanceof File || typeof value === "string" ? value : JSON.stringify(value);
    body.set(key, field);
  }
  return { body };
}

function richMessageAttachments(params) {
  const attachments = {};
  const media = params.rich_message.media?.map((item, index) => {
    if (!(item.media.media instanceof File)) return item;
    const name = `rich_media_${index}`;
    attachments[name] = item.media.media;
    return { ...item, media: { ...item.media, media: `attach://${name}` } };
  });
  return { ...params, ...attachments, rich_message: { ...params.rich_message, media } };
}

function albumAttachments(params) {
  const attachments = {};
  const media = params.media.map((item, index) => {
    if (!(item.media instanceof File)) return item;
    const name = `album_media_${index}`;
    attachments[name] = item.media;
    return { ...item, media: `attach://${name}` };
  });
  return { ...params, ...attachments, media };
}

export function telegramApi(token, fetchTelegram = fetch) {
  const methods = [
    "getMe", "getChat", "getWebhookInfo", "getUpdates", "getFile", "sendMessage", "sendRichMessage", "editMessageText", "editMessageCaption",
    "editMessageReplyMarkup",
    "answerCallbackQuery", "copyMessage", "deleteMessages", "sendPhoto", "sendVideo", "sendDocument", "sendMediaGroup",
  ];
  const api = Object.fromEntries(methods.map((method) => [method, async (params = {}, signal) => {
    const deadline = AbortSignal.timeout(15000 + (params.timeout ?? 0) * 1000);
    let response;
    let result;
    try {
      response = await fetchTelegram(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        ...requestBody(method === "sendRichMessage" ? richMessageAttachments(params)
          : method === "sendMediaGroup" ? albumAttachments(params) : params),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      result = await response.json();
    } catch {
      // A transport failure can happen after the request reached Telegram.
      const status = response?.status;
      const rejected = [400, 401, 403, 404, 413, 415, 429].includes(status);
      throw new TelegramError(method, rejected ? status : 0, "Ошибка соединения или ответа Telegram.");
    }
    if (!result?.ok) {
      const description = String(result?.description ?? "Telegram отклонил запрос.").replaceAll(token, "[скрыто]");
      throw new TelegramError(method, result?.error_code ?? response.status, description, result?.parameters);
    }
    return result.result;
  }]));
  api.getFileContent = async (fileId) => {
    const { file_path: path } = await api.getFile({ file_id: fileId });
    if (!path) throw new TelegramError("getFileContent", 400, "Telegram не вернул путь к файлу.");
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    let response;
    try {
      response = await fetchTelegram(`https://api.telegram.org/file/bot${token}/${encodedPath}`, {
        redirect: "error", signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new TelegramError("getFileContent", 0, "Не удалось скачать файл Telegram.");
    }
    throw new TelegramError("getFileContent", response.status, "Не удалось скачать файл Telegram.");
  };
  return api;
}
