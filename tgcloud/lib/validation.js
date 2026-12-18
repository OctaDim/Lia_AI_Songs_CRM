const DRAFT_STEPS = new Set([
  "terms", "service", "duration", "currency", "speed", "occasion", "recipient", "story", "wishes",
  "files", "date", "time", "review", "sent",
]);
const MEDIA_TYPES = new Set(["photo", "video", "document"]);
const SEND_METHODS = new Set(["sendMessage", "sendPhoto", "sendVideo", "sendDocument", "sendRichMessage", "copyMessage"]);

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value) => typeof value === "string" && value.length > 0;
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;
export const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const optional = (value, predicate) => value == null || predicate(value);
const sendState = (value) => value === "sending" || value === "uncertain";
const groupSize = (value) => positiveId(value) && value <= 10;

export function clientProfile(value) {
  return object(value) && [value.first_name, value.last_name, value.username]
    .every((field) => optional(field, (text) => typeof text === "string"));
}

function chat(value) {
  return object(value) && Number.isSafeInteger(value.id) && value.id !== 0
    && ["private", "group", "supergroup", "channel"].includes(value.type)
    && (value.type !== "private" || positiveId(value.id));
}

function callbackData(value) {
  if (!string(value)) return false;
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes <= 64;
}

function incomingFile(file) {
  return object(file) && string(file.file_id)
    && (file.file_size == null || nonnegative(file.file_size))
    && (file.file_name == null || typeof file.file_name === "string")
    && (file.mime_type == null || typeof file.mime_type === "string");
}

export function incomingMessage(message) {
  return object(message) && chat(message.chat) && positiveId(message.message_id)
    && (message.text == null || typeof message.text === "string")
    && (message.caption == null || typeof message.caption === "string")
    && (message.media_group_id == null || string(message.media_group_id))
    && (message.reply_to_message == null || positiveId(message.reply_to_message.message_id))
    && (message.photo == null || (Array.isArray(message.photo) && message.photo.length > 0 && message.photo.every(incomingFile)))
    && (message.video == null || incomingFile(message.video))
    && (message.document == null || incomingFile(message.document));
}

export function incomingCallback(query) {
  return object(query) && string(query.id) && positiveId(query.from?.id)
    && (query.data == null || callbackData(query.data))
    && (query.message == null || (chat(query.message.chat) && positiveId(query.message.message_id)))
    && clientProfile(query.from);
}

function storedFile(file) {
  return object(file) && MEDIA_TYPES.has(file.kind) && string(file.fileId) && positiveId(file.source)
    && (file.size == null || nonnegative(file.size))
    && optional(file.sourceRemoved, (removed) => typeof removed === "boolean")
    && optional(file.restoredMessageId, positiveId)
    && [file.name, file.mimeType, file.caption].every((value) => value == null || typeof value === "string");
}

export function validateDraft(value) {
  if (!object(value) || !DRAFT_STEPS.has(value.step) || !nonnegative(value.page) || !object(value.answers)
      || !Object.values(value.answers).every((answer) => answer == null || typeof answer === "string")
      || !Array.isArray(value.files) || !value.files.every(storedFile)
      || !optional(value.fileLimitWarnings, (ids) => Array.isArray(ids) && ids.every(positiveId))
      || !optional(value.clearedMaterialMessageIds, (ids) => Array.isArray(ids) && ids.every(positiveId))
      || (value.quote != null && (!string(value.quote.price) || !string(value.quote.deposit)))
      || (value.dateView != null && (!Array.isArray(value.dateView) || value.dateView.length !== 2
        || !value.dateView.every(positiveId) || value.dateView[1] > 12))) {
    throw new TypeError("Некорректные сохранённые данные анкеты.");
  }
  const retry = value.reviewRetry;
  if (retry != null && (value.step !== "review" || value.pending != null || !object(retry)
      || !nonnegative(retry.readyAt) || !optional(retry.notice, string))) {
    throw new TypeError("Некорректные данные повтора показа анкеты.");
  }
  if (value.pending != null) {
    if (!object(value.pending.next) || value.pending.next.pending != null || !nonnegative(value.pending.readyAt)) {
      throw new TypeError("Некорректное сохранённое действие анкеты.");
    }
    validateDraft(value.pending.next);
  }
  const performer = value.performerSummary;
  const receipt = value.receipt;
  const materials = value.clientMaterials;
  const upload = (entry) => object(entry) && string(entry.id) && optional(entry.readyAt, nonnegative)
    && optional(entry.warningMessageId, positiveId)
    && optional(entry.warningDismissed, (dismissed) => typeof dismissed === "boolean")
    && optional(entry.result, (result) => ["accepted", "invalid", "overflow"].includes(result))
    && Array.isArray(entry.members) && entry.members.every((member) => positiveId(member?.source)
      && optional(member.file, (file) => storedFile(file) && file.source === member.source));
  if (!optional(value.clipUploads, (entries) => Array.isArray(entries) && entries.every(upload))
      || !optional(value.refreshClipPanel, (refresh) => typeof refresh === "boolean")
      || !optional(value.ownerRecipientId, positiveId)
      || !optional(value.ownerSendState, sendState)
      || !optional(value.ownerMaterialGroupSize, groupSize)
      || (value.acceptance != null && (!positiveId(value.acceptance.performerId) || !nonnegative(value.acceptance.at)
        || !optional(value.acceptance.markupPending, (pending) => typeof pending === "boolean")))
      || (performer != null && (!positiveId(performer.recipientId) || !optional(performer.messageId, positiveId)
        || !optional(performer.dueAt, nonnegative) || !optional(performer.leaseUntil, nonnegative)
        || !optional(performer.filesSent, (offset) => nonnegative(offset) && offset <= value.files.length)
        || !optional(performer.groupSize, groupSize) || !optional(performer.sendState, sendState)))
      || (materials != null && (!object(materials) || !nonnegative(materials.filesSent)
        || materials.filesSent > value.files.length || !Array.isArray(materials.messageIds)
        || !optional(materials.restoreUploads, (restore) => typeof restore === "boolean")
        || !materials.messageIds.every(positiveId) || !optional(materials.dueAt, nonnegative)
        || !optional(materials.notice, string)
        || !optional(materials.leaseUntil, nonnegative) || !optional(materials.groupSize, groupSize)
        || !optional(materials.sendState, sendState)))
      || (receipt != null && (!object(receipt)
        || ![receipt.summaryMessageId, receipt.confirmationMessageId, receipt.reviewPanelId].every((id) => optional(id, positiveId))
        || !optional(receipt.dueAt, nonnegative) || !optional(receipt.leaseUntil, nonnegative)
        || !optional(receipt.sendState, sendState)))) {
    throw new TypeError("Некорректные сохранённые данные доставки.");
  }
}

function markup(value) {
  if (value == null) return true;
  if (!object(value)) return false;
  if (Array.isArray(value.inline_keyboard)) {
    return value.inline_keyboard.every((row) => Array.isArray(row) && row.length > 0 && row.every((button) => {
      if (!string(button?.text)) return false;
      if (button.disabled != null) {
        return object(button.disabled) && Object.keys(button.disabled).length === 0
          && button.url == null && button.callback_data == null;
      }
      return button.url != null ? string(button.url) && button.callback_data == null : callbackData(button.callback_data);
    }));
  }
  if (value.remove_keyboard === true) return true;
  return Array.isArray(value.keyboard) && value.keyboard.every((row) => Array.isArray(row)
    && row.every((button) => string(button?.text)));
}

function mediaReference(value) {
  return string(value) || object(value);
}

function mediaItem(item) {
  return MEDIA_TYPES.has(item?.type) && mediaReference(item.media);
}

function validRequest(method, params) {
  if (method === "getFileContent") return string(params);
  if (!object(params)) return false;
  if (method === "answerCallbackQuery") return string(params.callback_query_id);
  if (!positiveId(params.chat_id) || !markup(params.reply_markup)) return false;
  if (params.reply_parameters != null && !positiveId(params.reply_parameters.message_id)) return false;
  switch (method) {
    case "sendMessage": return string(params.text);
    case "editMessageText": return positiveId(params.message_id) && string(params.text);
    case "sendPhoto": return mediaReference(params.photo);
    case "sendVideo": return mediaReference(params.video);
    case "sendDocument": return mediaReference(params.document);
    case "copyMessage": return positiveId(params.from_chat_id) && positiveId(params.message_id);
    case "editMessageCaption":
    case "editMessageReplyMarkup": return positiveId(params.message_id);
    case "deleteMessages": return Array.isArray(params.message_ids) && params.message_ids.length >= 1
      && params.message_ids.length <= 100 && params.message_ids.every(positiveId);
    case "sendMediaGroup": return Array.isArray(params.media) && params.media.length >= 2 && params.media.length <= 10
      && params.media.every(mediaItem) && (!params.media.some((item) => item.type === "document")
        || params.media.every((item) => item.type === "document"));
    case "sendRichMessage": return string(params.rich_message?.html) && Array.isArray(params.rich_message.media)
      && params.rich_message.media.length <= 50 && params.rich_message.media.every((item) =>
        /^[A-Za-z0-9_-]{1,64}$/.test(item?.id ?? "") && mediaItem(item.media))
      && new Set(params.rich_message.media.map((item) => item.id)).size === params.rich_message.media.length;
    default: return true;
  }
}

export function checkedTelegramApi(api) {
  return new Proxy(api, {
    get(target, method, receiver) {
      const call = Reflect.get(target, method, receiver);
      if (typeof call !== "function") return call;
      return async (params) => {
        if (!validRequest(method, params)) {
          throw Object.assign(new TypeError(`Некорректный запрос Telegram (${method}).`), { requestNotSent: true });
        }
        const result = await call.call(target, params);
        if ((SEND_METHODS.has(method) && !positiveId(result?.message_id)) || (method === "sendMediaGroup"
          && (!Array.isArray(result) || result.length !== params.media.length || !result.every(({ message_id }) => positiveId(message_id))))) {
          throw new TypeError(`Некорректный ответ Telegram (${method}).`);
        }
        return result;
      };
    },
  });
}
