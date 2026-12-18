import { MATERIALS_STEP_ENABLED, OWNER_ID, PERFORMER_ID } from "./config.js";
import {
  button, BUTTON_ACCENT, clearFiles, hasMaterialsStep, minskNow, move, nextError, OCCASIONS, OPTIONS, orderQuote, render,
  REVIEW_HEADING, selectDate, summary, TEXT_FIELDS, TEXT_KEYBOARD_HINTS, WISH_STYLES,
} from "./form.js";
import { attachment, exceedsMaterialLimits, MATERIAL_LIMIT_TEXT, visibleUploadMessage } from "./materials.js";
import { missingSummary, restoreUploadPart, sendMaterialPart } from "./material-delivery.js";
import { checkedTelegramApi, incomingCallback, incomingMessage, positiveId } from "./validation.js";

const NO_PREVIEW = { is_disabled: true };
const FILES_LIMIT_WARNING = "⚠️ Файлы не прикреплены. Превышен лимит - максимум 50 файлов. "
  + "Возможно прикрепить до 40 фото и документов, до 10 видео, всего - до 50 файлов";
const ALBUM_LIMIT_WARNING = `⚠️ Пакет не прикреплён. ${MATERIAL_LIMIT_TEXT} Остальные материалы можно отправить исполнителю позже.`;
const CHOICE_DELAY = 100;
const REVIEW_LEASE_MS = 60_000;
const REVIEW_IMAGE_VERSION = 2;
const PHOTO_CAPTION_LIMIT = 1024;
const REVIEW_TITLE = `👉 ${REVIEW_HEADING}`;
const REVIEW_TITLE_BOLD = { type: "bold", offset: "👉 ".length, length: REVIEW_HEADING.length };
const ALBUM_DELAY = 2000;
const FULL_ALBUM_DELAY = 4000;
const UPLOAD_PANEL_LEASE = 30_000;
const SHORT_DEADLINE = "До запрошенного Вами срока создания песни - меньше недели.";
const ACCEPTED_TERMS = "Условия приняты. Исполнитель подтвердит, сможет ли выполнить работу к указанному сроку.";
const REPLY_HINTS = new Set([
  ...Object.values(TEXT_KEYBOARD_HINTS),
  "👆Отправьте ответ сообщением, до 200 знаков.👆",
  "👇Отправьте ответ сообщением, до 200 знаков.👇",
]);

function marksChoice(draft, action) {
  if (Object.hasOwn(OPTIONS, draft.step)) return action.startsWith("option:");
  if (draft.step === "occasion") return action.startsWith("occasion:");
  if (draft.step === "recipient" || draft.step === "story") return action === `${draft.step}:none`;
  if (draft.step === "wishes") return action.startsWith("wishes:");
  return draft.step === "date" && action.startsWith("date:");
}

function firstPendingUpload(draft) {
  return draft.clipUploads?.find((upload) => upload.readyAt != null);
}

function lastPendingUpload(draft, id) {
  return !draft.clipUploads.some((upload) => upload.id !== id && upload.readyAt != null);
}

function hasActiveAlbumWarning(upload) {
  return upload?.result === "overflow" && !upload.warningDismissed;
}

function stageUpload(draft, msg, item, now) {
  const source = msg.message_id;
  if (source <= draft.clearedFilesAt || draft.files.some((file) => file.source === source)) return false;
  const id = msg.media_group_id ? `album:${msg.media_group_id}` : `file:${source}`;
  // Keep the stored key so queued albums from earlier versions can still be processed.
  const uploads = [...(draft.clipUploads ?? [])];
  const index = uploads.findIndex((upload) => upload.id === id);
  const upload = uploads[index] ?? { id, members: [] };
  if (upload.members.some((member) => member.source === source)) return false;

  const members = [...upload.members, { source, file: item ? { ...item, source, caption: msg.caption ?? "" } : null }];
  const readyAt = Math.max(now + (msg.media_group_id && members.length >= 10 ? FULL_ALBUM_DELAY : ALBUM_DELAY),
    ...uploads.filter((entry) => !entry.result && entry.readyAt != null).map((entry) => entry.readyAt));
  uploads[index < 0 ? uploads.length : index] = {
    ...upload,
    members,
    readyAt,
    result: upload.result === "accepted" ? null : upload.result ?? null,
  };
  // Telegram can split one selection into several albums. Extend the quiet period for the whole series.
  draft.clipUploads = uploads.map((entry) => !entry.result && entry.readyAt != null ? { ...entry, readyAt } : entry);
  return true;
}

function summaryHtml(text, entities) {
  const escape = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  let html = "";
  let offset = 0;
  for (const { offset: start, length } of entities) {
    html += escape(text.slice(offset, start)) + "<b>" + escape(text.slice(start, start + length)) + "</b>";
    offset = start + length;
  }
  return html + escape(text.slice(offset));
}

function summaryCaptionRejected(error) {
  return error.code === 400 && /caption|parse entities/i.test(error.description ?? "");
}

function callbackChange(draft, row, action, query, now, timestamp, materialsEnabled) {
  let advance = false;
  let notice;
  let submission;
  if (action === "submit" && draft.step === "review") {
    const error = nextError(draft, now);
    if (error) return { error };
    draft.step = "sent";
    draft.quote = orderQuote(draft);
    draft.receipt = { dueAt: timestamp, reviewPanelId: row.panel_id };
    const { first_name, last_name, username } = query.from;
    submission = { client: { first_name, last_name, username }, now: timestamp };
  } else if ((action === "next" && draft.step !== "review")
    || (action === "files:skip" && draft.step === "files" && draft.files.length === 0)) {
    advance = true;
  } else if (action === "back") {
    move(draft, -1, now, materialsEnabled);
  } else if (action === "clear" && draft.step === "files") {
    const visible = draft.files.map(visibleUploadMessage).filter(positiveId);
    draft.clipUploads = draft.clipUploads?.map((upload) => {
      if (!hasActiveAlbumWarning(upload)) return upload;
      if (positiveId(upload.warningMessageId)) visible.push(upload.warningMessageId);
      return { ...upload, warningMessageId: null, warningDismissed: true };
    });
    draft.clearedMaterialMessageIds = [...(draft.clearedMaterialMessageIds ?? []), ...visible];
    clearFiles(draft);
  } else if (action === "clear" && draft.step === "wishes") {
    delete draft.answers.wishes;
  } else if (draft.step === "occasion" && action.startsWith("occasion:")) {
    const key = action.slice("occasion:".length);
    if (!Object.hasOwn(OCCASIONS, key)) return { error: "Этот повод недоступен." };
    draft.answers.occasion = OCCASIONS[key].label;
    advance = true;
  } else if ((draft.step === "recipient" || draft.step === "story") && action === `${draft.step}:none`) {
    draft.answers[draft.step] = OCCASIONS.none.label;
    advance = true;
  } else if (draft.step === "wishes" && action.startsWith("wishes:")) {
    const key = action.slice("wishes:".length);
    if (key === "skip") delete draft.answers.wishes;
    else if (Object.hasOwn(WISH_STYLES, key)) draft.answers.wishes = WISH_STYLES[key].label;
    else return { error: "Этот стиль недоступен." };
    advance = true;
  } else if (action.startsWith("option:") && Object.hasOwn(OPTIONS, draft.step)) {
    const key = action.slice("option:".length);
    if (!Object.hasOwn(OPTIONS[draft.step], key)) return { error: "Этот вариант недоступен." };
    if (draft.step === "service") {
      const previous = draft.answers.service ?? draft.serviceBeforeBack;
      if (previous !== key) {
        delete draft.answers.duration;
        clearFiles(draft);
      }
      delete draft.serviceBeforeBack;
    }
    draft.answers[draft.step] = key;
    advance = true;
  } else if (draft.step === "date") {
    if (!selectDate(draft, action, now)) return { error: "Эта дата недоступна." };
    advance = action.startsWith("date:");
  } else return { error: "Действие недоступно на этом шаге." };
  if (advance) {
    const error = nextError(draft, now);
    if (error) return { error };
    if (draft.step === "date" && draft.answers.speed === "normal"
        && Date.parse(draft.answers.date) - Date.parse(now.day) < 7 * 86400_000) {
      notice = `${SHORT_DEADLINE} Исполнитель уточнит, успеет ли к этой дате.`;
    }
    move(draft, 1, now, materialsEnabled);
  }
  draft.page = row.data.page + 1;
  return { notice, submission };
}

export function createBot({
  api: uncheckedApi, store, tasks, welcomePhoto, summaryPhoto, clipHintPhoto, makeMaterialFile,
  owner = OWNER_ID, performer = PERFORMER_ID, clock = Date.now, materialsEnabled = MATERIALS_STEP_ENABLED,
}) {
  const api = checkedTelegramApi(uncheckedApi);
  const epoch = () => Math.floor(clock() / 1000);

  function staffPlacedOrder(order) {
    return order.client_id === (order.data.ownerRecipientId ?? owner)
      || order.client_id === (order.data.performerSummary?.recipientId ?? performer);
  }

  function sharesWorkingSummary(clientId, data) {
    const recipient = data.ownerRecipientId ?? owner;
    return recipient !== clientId && recipient === data.performerSummary?.recipientId;
  }

  function clientMaterialsUncertain(data) {
    const materials = data.clientMaterials;
    return materials?.sendState === "uncertain"
      || (materials?.sendState === "sending" && materials.leaseUntil <= epoch());
  }

  function clientMaterialsPending(data) {
    return data.clientMaterials?.dueAt != null && !clientMaterialsUncertain(data);
  }

  function send(chatId, text, rows, entities) {
    return api.sendMessage({
      chat_id: chatId, text, link_preview_options: NO_PREVIEW,
      ...(rows && { reply_markup: { inline_keyboard: rows } }),
      ...(entities && { entities }),
    });
  }

  async function sendReviewBanner(chatId, caption = {}) {
    try {
      const image = await api.sendPhoto({ chat_id: chatId, photo: summaryPhoto(), ...caption });
      return image.message_id;
    } catch (error) {
      if (error.code !== 400) throw error;
      return null;
    }
  }

  function panelButtons(row, rows) {
    const action = row.data.pending?.action;
    const calendarMarked = row.data.step === "date" && action?.startsWith("date:");
    const keepColumns = row.data.step === "occasion" || row.data.step === "wishes";
    return rows.map((line) => {
      const selected = action && !calendarMarked && line.find((item) => item.callback_data === action);
      const buttons = selected && !keepColumns ? [selected] : line;
      return buttons.map((item) => ({
        ...item,
        text: item === selected ? `${item.text} 💛💛💛` : item.text,
        callback_data: `${row.id}:${row.data.page}|${item.callback_data}`,
      }));
    });
  }

  async function discardPrompts(chatId, ids, oldPanel) {
    const messageIds = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (!messageIds.length) return true;
    const remove = (batch) => api.deleteMessages({ chat_id: chatId, message_ids: batch });
    let failure;
    try {
      await remove(messageIds);
      return true;
    } catch (error) {
      failure = error;
    }
    if (failure.code === 0 || failure.code >= 500) {
      try {
        await remove(messageIds);
        return true;
      } catch (error) {
        failure = error;
      }
    }
    let failedIds = messageIds;
    if (failure.code === 400 && messageIds.length > 1) {
      failedIds = [];
      for (const id of messageIds) {
        try {
          await remove([id]);
        } catch (error) {
          if (error.code === 429) {
            console.warn("Не удалось удалить сообщения предыдущего шага", error.code);
            return false;
          }
          failedIds.push(id);
        }
      }
    }
    if (!failedIds.length) return true;
    console.warn("Не удалось удалить сообщения предыдущего шага", failure.code);
    if (failure.code === 429 || !failedIds.includes(oldPanel)) return false;
    try {
      await api.editMessageReplyMarkup({
        chat_id: chatId, message_id: oldPanel, reply_markup: { inline_keyboard: [] },
      });
    } catch (error) {
      if (error.code !== 400) console.warn("Не удалось убрать кнопки предыдущего шага", error.code);
    }
    return false;
  }

  async function discardMaterialMessages(row, { hideUploads = row.data.step === "date" || row.data.step === "review" } = {}) {
    const { step, files, clipUploads, fileLimitWarnings, clearedMaterialMessageIds } = row.data;
    const messages = [...(clearedMaterialMessageIds ?? [])];
    if (step === "date" || step === "review") {
      const overflowWarnings = (clipUploads ?? []).filter(hasActiveAlbumWarning)
        .map((upload) => upload.warningMessageId).filter(positiveId);
      messages.push(...overflowWarnings, ...(fileLimitWarnings ?? []));
    }
    if (hideUploads) messages.push(...files.map(visibleUploadMessage).filter(positiveId));
    const messageIds = [...new Set(messages)];
    const removed = new Set();
    for (let offset = 0; offset < messageIds.length; offset += 100) {
      const batch = messageIds.slice(offset, offset + 100);
      if (await discardPrompts(row.client_id, batch)) batch.forEach((id) => removed.add(id));
    }
    if (!removed.size) return;
    const latest = await store.latest(row.client_id);
    if (latest?.id === row.id) await store.markMaterialMessagesRemoved(latest, removed);
  }

  async function warnAboutFileLimit(row) {
    const { message_id: warningId } = await send(row.client_id, FILES_LIMIT_WARNING);
    for (let attempt = 0; attempt < 8; attempt++) {
      const latest = await store.latest(row.client_id);
      if (latest?.id !== row.id || latest.client != null) break;
      const data = { ...latest.data, fileLimitWarnings: [...(latest.data.fileLimitWarnings ?? []), warningId] };
      if (await store.save(latest, data)) return discardMaterialMessages({ ...latest, data });
    }
    await discardPrompts(row.client_id, [warningId]);
  }

  async function showAlbumLimitWarnings(chatId, applicationId, expectedPanelId = null) {
    let row = await store.latest(chatId);
    if (row?.id !== applicationId || row.data.step !== "files" || !positiveId(row.panel_id)) return;
    if (expectedPanelId == null ? clientMaterialsPending(row.data) : row.panel_id !== expectedPanelId) return;
    const panelId = row.panel_id;
    const warnings = (row.data.clipUploads ?? []).filter(hasActiveAlbumWarning);
    for (const { id } of warnings) {
      const upload = row.data.clipUploads.find((entry) => entry.id === id);
      if (!hasActiveAlbumWarning(upload) || upload.warningMessageId > row.panel_id) continue;
      const { message_id: warningMessageId } = await send(chatId, ALBUM_LIMIT_WARNING);
      const clipUploads = row.data.clipUploads.map((entry) => entry === upload ? { ...entry, warningMessageId } : entry);
      const clearedMaterialMessageIds = [...(row.data.clearedMaterialMessageIds ?? [])];
      if (positiveId(upload.warningMessageId)) clearedMaterialMessageIds.push(upload.warningMessageId);
      const displayedFilesVersion = row.data.displayedFilesVersion === row.version
        ? row.version + 1 : row.data.displayedFilesVersion;
      const data = { ...row.data, clipUploads, clearedMaterialMessageIds, displayedFilesVersion };
      if (!await store.save(row, data)) {
        await discardPrompts(chatId, [warningMessageId]);
        return;
      }
      await discardMaterialMessages({ ...row, data });
      row = await store.latest(chatId);
      if (row?.id !== applicationId || row.data.step !== "files" || row.panel_id !== panelId) return;
    }
  }

  async function show(chatId, { fresh = false, notice, applicationId, uploadPanel = null, uploadRestore = false,
    reviewVersion, textOnly = false } = {}) {
    const row = await store.latest(chatId);
    if (!row || (applicationId != null && row.id !== applicationId)) return;
    const requiredReviewVersion = row.data.reviewRetry ? row.version : undefined;
    if (reviewVersion !== requiredReviewVersion) return;
    if (row.data.receipt?.dueAt != null) return;
    const welcome = row.data.step === "terms";
    const startMessageId = row.data.startMessageId ?? null;
    const submittedTextIds = row.data.submittedTextIds ?? [];
    const step = row.data.step;
    if (!uploadRestore && row.data.clientMaterials?.restoreUploads && clientMaterialsPending(row.data)) return;
    const pendingUpload = step === "files" ? firstPendingUpload(row.data) : null;
    if (uploadPanel) {
      if (pendingUpload?.id !== uploadPanel.id || pendingUpload.readyAt !== uploadPanel.readyAt
        || pendingUpload.result !== uploadPanel.result || !lastPendingUpload(row.data, uploadPanel.id)) return;
    } else if (pendingUpload) return;
    const clipHint = step === "files" && Boolean(clipHintPhoto);
    const clipHintChanged = clipHint !== Boolean(row.data.clipHintPanel);
    const filesChanged = step === "files"
      && row.data.files.length > 0 && row.data.displayedFilesVersion !== row.version;
    const reviewImageId = row.data.reviewImageId ?? null;
    const review = step === "review";
    const showReviewImage = review && !textOnly && Boolean(summaryPhoto);
    const hadReviewCaption = reviewImageId !== null && reviewImageId === row.panel_id;
    const [prompt, rows, formatting] = render(row, minskNow(clock()), { reviewHeading: "" });
    const prefix = notice ? `${notice}\n\n` : "";
    let text = prefix + prompt;
    const formatted = formatting?.map((entity) => ({ ...entity, offset: entity.offset + prefix.length }));
    let entities = notice?.startsWith(SHORT_DEADLINE)
      ? [{ type: "bold", offset: 0, length: SHORT_DEADLINE.length }, ...(formatted ?? [])] : formatted;
    const buttons = panelButtons(row, rows);
    const titlePrefix = `${REVIEW_TITLE}\n\n`;
    const reviewCaption = showReviewImage && [...(titlePrefix + text)].length <= PHOTO_CAPTION_LIMIT;
    const replyKeyboard = TEXT_KEYBOARD_HINTS[step] ?? null;
    const previousKeyboard = row.data.replyKeyboard ?? row.data.occasionKeyboard;
    const keyboardChanged = replyKeyboard !== (previousKeyboard || null);
    const previousHelper = row.data.replyHelperId ?? null;
    let newHelper = null;
    if (keyboardChanged) {
      // A Telegram message supports one kind of reply markup, so the two keyboards use separate messages.
      const helper = await api.sendMessage({
        chat_id: chatId, text: replyKeyboard ? "✍️ Свой ответ" : "Анкета сохранена.",
        reply_markup: replyKeyboard
          ? { keyboard: [[{ text: replyKeyboard }]], resize_keyboard: true }
          : { remove_keyboard: true },
      });
      newHelper = helper.message_id;
    }
    let currentReviewImageId = showReviewImage && !reviewCaption && !hadReviewCaption
      && row.data.reviewImageVersion === REVIEW_IMAGE_VERSION ? reviewImageId : null;
    let panel;
    let clipHintPanel = false;
    try {
      if (showReviewImage && !reviewCaption && currentReviewImageId == null) {
        currentReviewImageId = await sendReviewBanner(chatId, {
          caption: REVIEW_TITLE,
          caption_entities: [REVIEW_TITLE_BOLD], show_caption_above_media: false,
        });
      }
      if (review && currentReviewImageId == null) {
        text = titlePrefix + text;
        entities = [REVIEW_TITLE_BOLD, ...(entities ?? []).map((entity) => ({
          ...entity, offset: entity.offset + titlePrefix.length,
        }))];
      }
      const addedPhoto = currentReviewImageId != null && currentReviewImageId !== reviewImageId;
      if (!welcome && row.panel_id != null && !fresh && !keyboardChanged && !addedPhoto && !clipHintChanged
        && hadReviewCaption === reviewCaption && startMessageId === null && !submittedTextIds.length && !filesChanged) {
        let edited;
        try {
          const target = { chat_id: chatId, message_id: row.panel_id, reply_markup: { inline_keyboard: buttons } };
          if (reviewCaption || clipHint) {
            await api.editMessageCaption({ ...target, caption: text, ...(entities && { caption_entities: entities }) });
          } else {
            await api.editMessageText({
              ...target, text, link_preview_options: NO_PREVIEW, ...(entities && { entities }),
            });
          }
          edited = true;
        } catch (error) {
          if (error.code !== 400 || !/message/i.test(error.description ?? "")) throw error;
          edited = /not modified/i.test(error.description);
        }
        if (edited) {
          if (!reviewCaption && currentReviewImageId == null && (reviewImageId !== null || row.data.reviewRetry)
            && await store.setPanel(row, row.panel_id, replyKeyboard, previousHelper, { clipHintPanel: clipHint })) {
            await discardPrompts(chatId, [reviewImageId]);
          }
          await discardMaterialMessages(row);
          if (step === "files" && !uploadPanel) await showAlbumLimitWarnings(chatId, row.id, row.panel_id);
          return true;
        }
      }
      if (welcome) {
        panel = await api.sendPhoto({
          chat_id: chatId, photo: welcomePhoto(), caption: text, parse_mode: "HTML",
          reply_markup: { inline_keyboard: buttons },
        });
      } else if (reviewCaption || clipHint) {
        try {
          panel = await api.sendPhoto({
            chat_id: chatId, photo: clipHint ? clipHintPhoto() : summaryPhoto(), caption: text,
            ...(reviewCaption && { show_caption_above_media: false }),
            reply_markup: { inline_keyboard: buttons }, ...(entities && { caption_entities: entities }),
          });
          if (reviewCaption) currentReviewImageId = panel.message_id;
          clipHintPanel = clipHint;
        } catch (error) {
          if (error.code !== 400) throw error;
          if (reviewCaption) {
            currentReviewImageId = await sendReviewBanner(chatId);
          }
          panel = await send(chatId, text, buttons, entities);
        }
      } else {
        panel = await send(chatId, text, buttons, entities);
      }
    } catch (error) {
      await discardPrompts(chatId, [newHelper, currentReviewImageId !== reviewImageId ? currentReviewImageId : null]);
      throw error;
    }
    const helperId = replyKeyboard ? (newHelper ?? previousHelper) : null;
    const addedReviewImage = currentReviewImageId !== reviewImageId ? currentReviewImageId : null;
    const reviewImageVersion = currentReviewImageId == null ? null : REVIEW_IMAGE_VERSION;
    if (!await store.setPanel(row, panel.message_id, replyKeyboard, helperId, {
      reviewImageId: currentReviewImageId, reviewImageVersion, clipHintPanel,
    })) {
      await discardPrompts(chatId, [panel.message_id, newHelper, addedReviewImage]);
      return false;
    }
    const previousPanel = row.panel_id;
    await discardPrompts(chatId, [previousPanel, startMessageId, ...submittedTextIds,
      keyboardChanged ? previousHelper : null, replyKeyboard ? null : newHelper,
      currentReviewImageId === reviewImageId ? null : reviewImageId], previousPanel);
    await discardMaterialMessages(row);
    if (step === "files" && !uploadPanel) await showAlbumLimitWarnings(chatId, row.id, panel.message_id);
    return true;
  }

  async function restartApplication(chatId, previous, startMessageId) {
    const row = previous ?? await store.latest(chatId);
    if (row && clientMaterialsPending(row.data)) return;
    const current = row?.data.step === "terms" && row.data.page === 0 ? row : await store.open(chatId, row);
    if (startMessageId != null && current.data.step === "terms" && current.data.startMessageId == null) {
      await store.save(current, { ...current.data, startMessageId });
    }
    const abandoned = row?.data.clipUploads?.filter((upload) => upload.readyAt != null && upload.result !== "accepted");
    await discardPrompts(chatId, abandoned?.flatMap((upload) => upload.members.map((member) => member.source)) ?? []);
    if (row && row.id !== current.id && row.client == null) {
      await discardPrompts(chatId, row.data.clientMaterials?.messageIds ?? []);
    }
    return show(chatId, { fresh: true, applicationId: current.id });
  }

  async function answer(query, text) {
    try {
      await api.answerCallbackQuery({ callback_query_id: query.id, ...(text && { text }) });
    } catch (error) {
      if (error.code !== 400) console.warn("Не удалось подтвердить нажатие кнопки", error.code);
    }
  }

  async function queueDelivery(id, delay = 0) {
    try {
      if (delay) await tasks.enqueue("deliverOrder", { id }, { delay: Math.min(delay, 82800) });
      else await tasks.enqueue("deliverOrder", { id });
    } catch (error) {
      console.warn("Заявка ожидает планового запуска доставки", id, error.type);
    }
  }

  async function queueReceipt(id, delay = 0) {
    try {
      if (delay) await tasks.enqueue("deliverReceipt", { id }, { delay });
      else await tasks.enqueue("deliverReceipt", { id });
    } catch (error) {
      console.warn("Подтверждение заявки ожидает плановой доставки", id, error.type);
    }
  }

  async function queuePerformerSummary(id, delay = 0) {
    try {
      if (delay) await tasks.enqueue("deliverPerformerSummary", { id }, { delay: Math.min(delay, 82800) });
      else await tasks.enqueue("deliverPerformerSummary", { id });
    } catch (error) {
      console.warn("Сводка для исполнителя ожидает плановой доставки", id, error.type);
    }
  }

  async function queueChoice(id, delay = 0) {
    try {
      if (delay) await tasks.enqueue("advanceChoice", { id }, { delay });
      else await tasks.enqueue("advanceChoice", { id });
    } catch (error) {
      if (delay > 0 && delay < 1) return queueChoice(id, 1);
      console.warn("Подтверждённый выбор ожидает планового запуска", id, error.type);
    }
  }

  async function queueClipUploads(id, readyAt) {
    const delay = Math.max(0, Math.ceil((readyAt - clock()) / 1000));
    try {
      await tasks.enqueue("finishClipUploads", { id }, delay ? { delay } : undefined);
    } catch (error) {
      console.warn("Вложения ожидают плановой проверки", id, error.type);
    }
  }

  async function queueClientMaterials(id, delay = 0) {
    try {
      await tasks.enqueue("deliverClientMaterials", { id }, delay ? { delay } : undefined);
    } catch (error) {
      console.warn("Пакет клиента ожидает плановой отправки", id, error.type);
    }
  }

  async function finishClipUploads(input) {
    const id = input?.id;
    if (!positiveId(id)) return;
    for (let attempt = 0; attempt < 20; attempt++) {
      let row = await store.application(id);
      let upload = row && firstPendingUpload(row.data);
      if (!upload) return;
      if (upload.readyAt > clock()) return queueClipUploads(id, upload.readyAt);

      const sources = upload.members.map((member) => member.source);
      if (!upload.result) {
        const files = row.data.files.filter((file) => !sources.includes(file.source));
        const invalid = upload.members.some((member) => !member.file || member.source <= row.data.clearedFilesAt);
        const proposed = invalid ? files : [...files, ...upload.members.map((member) => member.file)];
        const result = invalid ? "invalid" : exceedsMaterialLimits(proposed) ? "overflow" : "accepted";
        if (result === "accepted") files.push(...upload.members.map((member) => member.file));
        files.sort((first, second) => first.source - second.source);
        const refreshFiles = result === "accepted" || files.length !== row.data.files.length;
        const clipUploads = row.data.clipUploads.map((entry) =>
          entry === upload ? { ...upload, result, refreshFiles } : entry);
        if (!await store.save(row, { ...row.data, files, clipUploads })) return;
        continue;
      }

      if ((await store.latest(row.client_id))?.id !== id) return;
      const refresh = row.data.step === "files" && (row.data.refreshClipPanel || upload.refreshFiles)
        && lastPendingUpload(row.data, upload.id);
      let panelSettled = refresh && row.data.displayedFilesVersion === row.version;
      if (refresh && !panelSettled) {
        // Claim the final refresh before sending a Telegram message, including when duplicate jobs arrive.
        const claimed = { ...upload, readyAt: clock() + UPLOAD_PANEL_LEASE };
        const data = { ...row.data, clipUploads: row.data.clipUploads.map((entry) => entry === upload ? claimed : entry) };
        if (!await store.save(row, data)) continue;
        row = { ...row, version: row.version + 1, data };
        upload = claimed;
      }
      let reported = Boolean(upload.reported);
      let retryAt = null;
      try {
        if (upload.result !== "accepted") {
          if (!reported && upload.result === "invalid") {
            await send(row.client_id, "⚠️ Пакет не прикреплён. Отправьте фотографии, видео или документы.");
          }
          reported = true;
          try {
            await api.deleteMessages({ chat_id: row.client_id, message_ids: sources });
          } catch (error) {
            if (error.code !== 400) throw error;
            await discardPrompts(row.client_id, sources);
          }
        }
        if (refresh && !panelSettled) {
          panelSettled = await show(row.client_id, { applicationId: id, uploadPanel: upload });
        } else if (row.data.step === "date" && (upload.result === "accepted" || upload.refreshFiles)) {
          await show(row.client_id, { applicationId: id });
        }
      } catch (error) {
        retryAt = clock() + Math.max(2, error.parameters?.retry_after ?? 0) * 1000;
        console.warn("Проверка вложений отложена", id, error.code);
      }

      if (row.data.step === "files" && lastPendingUpload(row.data, upload.id) && (!refresh || panelSettled)) {
        try {
          await showAlbumLimitWarnings(row.client_id, id);
        } catch (error) {
          retryAt = Math.max(retryAt ?? 0, clock() + Math.max(2, error.parameters?.retry_after ?? 0) * 1000);
          console.warn("Предупреждение о пакете ожидает повторной отправки", id, error.code);
        }
      }

      const latest = await store.latest(row.client_id);
      const current = latest?.id === id ? firstPendingUpload(latest.data) : null;
      if (current?.id !== upload.id || current.result !== upload.result) {
        if (latest?.id !== id) return;
        continue;
      }
      const changed = current.members.length !== upload.members.length || current.readyAt !== upload.readyAt;
      if (refresh && !panelSettled && latest.data.step === "files" && lastPendingUpload(latest.data, current.id)) {
        retryAt ??= clock() + ALBUM_DELAY;
      }
      const readyAt = changed ? current.readyAt : retryAt;
      const members = readyAt === null && reported ? sources.map((source) => ({ source })) : current.members;
      const clipUploads = latest.data.clipUploads.map((entry) => entry === current
        ? { ...current, readyAt, reported: reported || current.reported, members }
        : entry);
      const displayedFilesVersion = latest.data.displayedFilesVersion === latest.version
        ? latest.version + 1 : latest.data.displayedFilesVersion;
      const refreshClipPanel = latest.data.step === "files" && Boolean(latest.data.refreshClipPanel || current.refreshFiles)
        && (!panelSettled || changed || retryAt !== null);
      const data = { ...latest.data, displayedFilesVersion, clipUploads, refreshClipPanel };
      if (await store.save(latest, data)) await discardMaterialMessages({ ...latest, data });
    }
  }

  async function confirmChoice(query, row, selection) {
    await answer(query);
    const [, rows] = render(row, minskNow(clock()));
    try {
      await api.editMessageReplyMarkup({
        chat_id: row.client_id, message_id: row.panel_id,
        reply_markup: { inline_keyboard: panelButtons(row, rows) },
      });
    } catch (error) {
      if (error.code === 400 && !/not modified/i.test(error.description ?? "")) {
        await show(row.client_id, { fresh: true, applicationId: row.id });
      } else if (error.code !== 400) {
        console.warn("Не удалось отметить выбор на клавиатуре", error.code);
      }
    }
    selection.readyAt = clock() + CHOICE_DELAY;
    if (await store.save(row, row.data)) {
      await queueChoice(row.id, Math.max(0, (selection.readyAt - clock()) / 1000));
    }
  }

  function pendingReview(notice) {
    return { readyAt: clock() + REVIEW_LEASE_MS, notice };
  }

  async function showCalendarReview(row, textOnly = false) {
    const { id, client_id: chatId, version, data } = row;
    try {
      // After an ambiguous send, edit the known calendar instead of sending another photo.
      await show(chatId, { applicationId: id, reviewVersion: version, notice: data.reviewRetry.notice, textOnly });
    } catch (error) {
      // Only an explicit permanent Telegram rejection cancels the saved recovery.
      if (!Number.isInteger(error.code)) throw error;
      const current = await store.latest(chatId);
      if (current?.id !== id || current.version !== version || !current.data.reviewRetry) return;
      if (error.code !== 0 && error.code !== 429 && error.code < 500) {
        delete current.data.reviewRetry;
        await store.save(current, current.data);
        throw error;
      }
      const retryAfter = error.parameters?.retry_after;
      const delay = positiveId(retryAfter) ? Math.max(5, retryAfter) : 5;
      current.data.reviewRetry.readyAt = clock() + delay * 1000;
      if (await store.save(current, current.data)) await queueChoice(id, delay);
    }
  }

  async function advanceChoice(input) {
    const id = input?.id;
    if (!positiveId(id)) return;
    const row = await store.application(id);
    if (row?.data.reviewRetry) {
      if (row.data.reviewRetry.readyAt > clock()) return;
      row.data.reviewRetry.readyAt = clock() + REVIEW_LEASE_MS;
      if (!await store.save(row, row.data)) return;
      return showCalendarReview({ ...row, version: row.version + 1 }, true);
    }
    const selection = row?.data.pending;
    if (!selection) return;
    const remaining = selection.readyAt - clock();
    if (remaining > 0) return queueChoice(id, Math.ceil(remaining / 1000));
    const next = selection.next;
    if (next.step === "review") {
      const upload = firstPendingUpload(row.data);
      if (upload) return queueChoice(id, Math.max(1, Math.ceil((upload.readyAt - clock()) / 1000)));
      next.files = row.data.files;
      next.clipUploads = row.data.clipUploads;
      next.fileLimitWarnings = row.data.fileLimitWarnings;
      next.clearedMaterialMessageIds = row.data.clearedMaterialMessageIds;
      next.clientMaterials = materialsEnabled && next.files.length
        ? { dueAt: epoch(), filesSent: 0, messageIds: [], notice: selection.notice }
        : null;
      // Persist the unfinished screen with the date. setPanel clears it atomically.
      if (!next.clientMaterials) next.reviewRetry = pendingReview(selection.notice);
    }
    if (!await store.save(row, next)) return;
    if (next.step === "review") {
      await discardPrompts(row.client_id, row.data.clientMaterials?.messageIds ?? []);
      await discardMaterialMessages({ ...row, data: next });
      if (next.clientMaterials) return queueClientMaterials(id);
      return showCalendarReview({ ...row, version: row.version + 1, data: next });
    }
    await show(row.client_id, { notice: selection.notice, applicationId: row.id });
  }

  async function stale(query, row) {
    await answer(query, "Эта кнопка устарела. Используйте кнопки в последнем сообщении бота.");
    if (query.message.message_id === row?.panel_id) await show(row.client_id);
  }

  async function callback(query) {
    if (!incomingCallback(query)) return;
    const chatId = query.from.id;
    if (query.message?.chat?.id !== chatId || query.message.chat.type !== "private") return answer(query);
    const acknowledgement = /^accept:(\d+)$/.exec(query.data ?? "");
    if (acknowledgement) {
      const id = Number(acknowledgement[1]);
      if (!positiveId(id)) return answer(query, "Эта кнопка недоступна.");
      const order = await store.application(id);
      const delivery = order?.data.performerSummary;
      if (delivery?.recipientId !== chatId || delivery.messageId !== query.message.message_id) {
        return answer(query, "Эта кнопка недоступна.");
      }
      const notify = !staffPlacedOrder(order);
      const accepted = await store.acknowledge(id, chatId, delivery.messageId, epoch(), notify);
      if (accepted && notify) await queueReceipt(id);
      if (accepted || order.data.acceptance?.markupPending) await queuePerformerSummary(id);
      return answer(query, accepted ? "Получение заявки подтверждено." : "Получение заявки уже подтверждено.");
    }
    const chat = /^(chat|relay):(\d+)$/.exec(query.data ?? "");
    if (chat) {
      const route = await store.replyRoute(chatId, query.message.message_id);
      if (route?.order_id !== Number(chat[2])) return answer(query, "Эта кнопка недоступна.");
      if (chat[1] === "chat") {
        await refreshFinalContact(await store.application(route.order_id), chatId, query.message.message_id);
        return answer(query, "Кнопка обновлена. Нажмите её ещё раз.");
      }
      await store.selectReply(chatId, route);
      return answer(query, route.side === "client"
        ? "Отправьте сообщение исполнителю в этом чате." : "Отправьте сообщение клиенту в этом чате.");
    }
    const newOrder = /^new-order:(\d+)$/.exec(query.data ?? "");
    if (newOrder) {
      const submitted = await store.application(Number(newOrder[1]));
      const receipt = submitted?.data.receipt;
      if (submitted?.client_id !== chatId || ![receipt?.summaryMessageId, receipt?.confirmationMessageId]
        .includes(query.message.message_id)) {
        return answer(query, "Эта кнопка недоступна.");
      }
      await answer(query);
      await store.takeSelectedReply(chatId);
      return restartApplication(chatId);
    }
    const [token, action] = (query.data ?? "").split("|");
    for (let attempt = 0; attempt < 8; attempt++) {
      const row = await store.latest(chatId);
      if (row && clientMaterialsPending(row.data)) return answer(query, "Собираю пакет материалов. Подождите немного.");
      if (!row || token !== `${row.id}:${row.data.page}` || query.message.message_id !== row.panel_id) {
        return stale(query, row);
      }
      if (action === "noop") return answer(query);
      if (action === "home" || (action === "new" && row.data.step === "sent")) {
        await answer(query);
        await store.takeSelectedReply(chatId);
        return restartApplication(chatId, row);
      }
      if (row.data.pending) return answer(query);
      if (firstPendingUpload(row.data)) return answer(query, "Проверяю загруженные файлы. Подождите немного.");
      if (row.data.step === "sent") {
        await answer(query);
        return show(chatId, { applicationId: row.id });
      }
      const draft = { ...row.data, answers: { ...row.data.answers } };
      const timestamp = clock();
      const { error, notice, submission } = callbackChange(
        draft, row, action ?? "", query, minskNow(timestamp), Math.floor(timestamp / 1000), materialsEnabled,
      );
      if (error) return answer(query, error);
      const previousMaterials = row.data.clientMaterials;
      const obsoletePackage = !submission && draft.step !== "review" && !previousMaterials?.restoreUploads
        ? previousMaterials : null;
      if (obsoletePackage || previousMaterials?.restoreUploads) delete draft.clientMaterials;
      const restoringUploads = row.data.step === "date" && draft.step === "files"
        && (draft.files.length > 0 || draft.clipUploads?.some(hasActiveAlbumWarning));
      if (restoringUploads) {
        draft.clientMaterials = { restoreUploads: true, filesSent: 0, messageIds: [], dueAt: epoch() };
      }
      if (marksChoice(row.data, action ?? "")) {
        // The longer deadline recovers a selection if the process stops while marking its button.
        const selection = { action, next: draft, notice, readyAt: clock() + 30_000 };
        const data = { ...row.data, pending: selection };
        if (!await store.save(row, data)) continue;
        return confirmChoice(query, { ...row, version: row.version + 1, data }, selection);
      }
      if (submission) {
        draft.ownerRecipientId = owner;
        if (Number.isSafeInteger(performer)) {
          draft.performerSummary = { recipientId: performer, dueAt: submission.now };
        }
        submission.skipOwnerDelivery = sharesWorkingSummary(chatId, draft);
      }
      if (!await store.save(row, draft, submission)) continue;
      await answer(query);
      if (submission) {
        await queueReceipt(row.id);
        const performerRecipient = draft.performerSummary?.recipientId;
        if (performerRecipient != null && performerRecipient !== chatId) await queuePerformerSummary(row.id);
        if (owner !== chatId && owner !== performerRecipient) await queueDelivery(row.id);
        return;
      }
      if (obsoletePackage) await discardPrompts(chatId, obsoletePackage.messageIds);
      if (restoringUploads) return queueClientMaterials(row.id);
      return show(chatId, { fresh: row.data.step === "terms", notice, applicationId: row.id });
    }
    return answer(query, "Анкета обновляется. Нажмите ещё раз.");
  }

  async function relay(chatId, messageId, route) {
    const receiver = route.target_id;
    const isOwner = route.side === "owner";
    const side = isOwner ? "client" : "owner";
    try {
      const heading = await send(receiver, `${isOwner ? "Исполнитель" : "Клиент"} • заявка №${route.order_id}\n`
        + "Ответьте на это сообщение, чтобы продолжить.");
      await store.saveReply(receiver, heading.message_id, route.order_id, chatId, side);
      const delivered = await api.copyMessage({
        chat_id: receiver, from_chat_id: chatId, message_id: messageId,
        reply_parameters: { message_id: heading.message_id },
      });
      await store.saveReply(receiver, delivered.message_id, route.order_id, chatId, side);
    } catch (error) {
      if (error.code == null) throw error;
      await send(chatId, "Бот не смог переслать сообщение. Попробуйте снова или напишите собеседнику напрямую.");
    }
  }

  async function message(msg) {
    if (!incomingMessage(msg) || msg.chat.type !== "private") return;
    const chatId = msg.chat.id;
    const text = msg.text?.trim() ?? "";
    if (/^\/start(?:@\w+)?(?:\s|$)/.test(text)) {
      await store.takeSelectedReply(chatId);
      if (chatId === performer) {
        await store.wakePerformerSummaries(chatId, epoch());
        await deliverPendingPerformerSummaries();
      }
      return restartApplication(chatId, null, msg.message_id);
    }

    if (msg.reply_to_message) {
      const route = await store.replyRoute(chatId, msg.reply_to_message.message_id);
      if (route) {
        await store.takeSelectedReply(chatId);
        return relay(chatId, msg.message_id, route);
      }
    } else {
      const selected = await store.takeSelectedReply(chatId);
      if (selected) return relay(chatId, msg.message_id, selected);
    }

    for (let attempt = 0; attempt < 20; attempt++) {
      const row = await store.latest(chatId);
      if (!row) {
        await store.open(chatId);
        return show(chatId);
      }
      const draft = row.data;
      if (clientMaterialsPending(draft)) return;
      const calendarAcceptsMaterials = draft.step === "date" && hasMaterialsStep(draft.answers.service, materialsEnabled);
      const item = draft.step === "files" || calendarAcceptsMaterials ? attachment(msg) : null;
      const calendarUpload = calendarAcceptsMaterials && (item || msg.media_group_id);
      if (draft.step !== "files" && msg.media_group_id) {
        const rejected = draft.clipUploads?.some((upload) => upload.id === `album:${msg.media_group_id}`
          && (upload.result === "overflow" || upload.result === "invalid"));
        if (rejected) return discardPrompts(chatId, [msg.message_id]);
      }
      if (draft.pending && !calendarUpload) return;
      if (text && msg.message_id <= draft.lastTextId) {
        if (msg.message_id === draft.lastTextId && draft.displayedTextId !== draft.lastTextId) {
          return show(chatId, { fresh: true, applicationId: row.id });
        }
        return;
      }
      if (REPLY_HINTS.has(text) || text === draft.replyKeyboard) {
        const hint = TEXT_KEYBOARD_HINTS[draft.step];
        if (!hint) return show(chatId);
        return show(chatId, { notice: "✍️ Переключитесь на обычную клавиатуру и напишите свой вариант." });
      }
      if (draft.step === "sent") {
        if (draft.receipt?.summaryMessageId != null) return;
        return show(chatId, { notice: "Чтобы написать исполнителю, ответьте на его сообщение. Для нового заказа используйте кнопку под заявкой или /start." });
      }
      const acceptsText = Object.hasOwn(TEXT_FIELDS, draft.step);
      if (acceptsText) {
        const [limit] = TEXT_FIELDS[draft.step];
        if (!text || text.length > limit) return show(chatId, { notice: `Отправьте текстовое сообщение до ${limit} знаков.` });
        draft.answers[draft.step] = text;
        draft.lastTextId = msg.message_id;
        if (Object.hasOwn(TEXT_KEYBOARD_HINTS, draft.step)) {
          const submittedStep = draft.step;
          move(draft, 1, minskNow(clock()), materialsEnabled);
          draft.page += 1;
          if (draft.step !== submittedStep) {
            draft.submittedTextIds = [...(draft.submittedTextIds ?? []), msg.message_id];
          }
        }
      } else if (draft.step === "files" || calendarUpload) {
        if (msg.media_group_id || (item && firstPendingUpload(draft))) {
          if (!stageUpload(draft, msg, item, clock())) return;
          if (!await store.save(row, draft)) continue;
          return queueClipUploads(row.id, firstPendingUpload(draft).readyAt);
        }
        if (!item) {
          return show(chatId, { notice: "Прикрепите фотографию, видео или документ." });
        }
        const source = msg.message_id;
        if (source <= draft.clearedFilesAt) return;
        if (draft.files.some((file) => file.source === source)) {
          if (draft.step === "files" && draft.displayedFilesVersion !== row.version) {
            return show(chatId, { applicationId: row.id });
          }
          return;
        }
        const file = { ...item, source, caption: msg.caption ?? "" };
        const files = [...draft.files, file];
        if (exceedsMaterialLimits(files)) {
          await discardPrompts(chatId, [source]);
          return warnAboutFileLimit(row);
        }
        draft.files = files.sort((a, b) => a.source - b.source);
      } else {
        return show(chatId, { notice: "На этом шаге используйте кнопки под вопросом." });
      }
      if (!await store.save(row, draft)) continue;
      if (calendarUpload) return discardMaterialMessages({ ...row, data: draft });
      return show(chatId, { fresh: acceptsText, applicationId: row.id });
    }
    return send(chatId, "Анкета обновляется. Если ответ не появился, отправьте его повторно.");
  }

  function orderSummary(order, client) {
    const username = order.client.username;
    const hasUsername = /^[A-Za-z0-9_]{1,32}$/.test(username ?? "");
    const name = [order.client.first_name, order.client.last_name].filter(Boolean).join(" ");
    const contact = client ? undefined : hasUsername ? `${name} (@${username})` : `${name} (ID ${order.client_id})`;
    const { text, entities } = summary(order.data, `Новая заявка №${order.id}`, contact);
    return { entities, text: text + "\n\n" + ACCEPTED_TERMS };
  }

  async function withContactButton(order, client, apply, ownerCopy = false) {
    const targetId = client ? order.data.performerSummary?.recipientId ?? order.data.ownerRecipientId ?? owner : order.client_id;
    const label = client ? "Чат с исполнителем" : ownerCopy ? "Открыть чат с клиентом" : "Чат с клиентом";
    const relay = button("Написать через бота", "💬", `relay:${order.id}`, BUTTON_ACCENT);
    let profile;
    try {
      profile = await api.getChat({ chat_id: targetId });
    } catch (error) {
      if (![400, 403].includes(error.code)) throw error;
    }
    const username = profile ? profile.username : (!client && order.client.username);
    const publicName = typeof username === "string" && /^[A-Za-z0-9_]{1,32}$/.test(username);
    if (!publicName && profile?.has_private_forwards) return apply(relay);
    const url = publicName ? `https://t.me/${username}` : `tg://user?id=${targetId}`;
    try {
      return await apply({ text: `💬 ${label}`, url, style: BUTTON_ACCENT });
    } catch (error) {
      if (publicName || error.code !== 400 || !/user.*(invalid|privacy|restricted|not found)|BUTTON_URL_INVALID/i.test(error.description ?? "")) throw error;
      return apply(relay);
    }
  }

  async function refreshFinalContact(order, chatId, messageId) {
    if (!order) return;
    const delivery = order.data.performerSummary;
    let side;
    if (chatId === order.client_id && messageId === order.data.receipt?.summaryMessageId) side = "client";
    else if (chatId === delivery?.recipientId && messageId === delivery.messageId) side = "performer";
    else if (chatId === (order.data.ownerRecipientId ?? owner) && messageId === order.summary_id) side = "owner";
    if (!side) return;
    try {
      return await withContactButton(order, side === "client", (contact) => api.editMessageReplyMarkup({
        chat_id: chatId, message_id: messageId,
        reply_markup: { inline_keyboard: summaryButtons(order, contact, side) },
      }), side === "owner");
    } catch (error) {
      if (error.code !== 400 || !/not modified/i.test(error.description ?? "")) throw error;
    }
  }

  function sendFinalSummary(order, recipient, side, ship) {
    return withContactButton(order, side === "client", (contact) =>
      ship(() => sendIllustratedSummary(order, recipient, contact, side)), side === "owner");
  }

  function deliveryAttempt(order, side) {
    let uncertain = false;
    return {
      get uncertain() { return uncertain; },
      async ship(sendToTelegram) {
        if (!await store.beginSend(order, side, epoch())) throw new Error("Истёк срок обработки доставки.");
        try {
          return await sendToTelegram();
        } catch (error) {
          // SDK rejections have a Bot API code. A lost or malformed response gives no proof of rejection.
          uncertain = !error?.requestNotSent && !(error?.code >= 400);
          if (uncertain) console.warn("Результат доставки неизвестен", order.id, side);
          throw error;
        }
      },
    };
  }

  async function finishMaterialsAtReview(order, delivery, notice) {
    const data = { ...order.data, reviewRetry: pendingReview(notice) };
    if (!await store.finishClientMaterials(order, delivery, data)) return;
    if (!delivery) await discardPrompts(order.client_id, order.data.clientMaterials.messageIds);
    return showCalendarReview({ ...order, version: order.version + 1, data });
  }

  async function deliverClientMaterials(input) {
    const id = input?.id;
    if (!positiveId(id)) return;
    let order = await store.claimClientMaterials(id, epoch());
    if (!order) return;
    const chatId = order.client_id;
    const delivery = order.data.clientMaterials;
    if (!materialsEnabled) {
      if (order.data.step === "review") return finishMaterialsAtReview(order, null, delivery.notice);
      if (await store.finishClientMaterials(order, null)) await show(chatId, { applicationId: id });
      return;
    }
    const restoring = order.data.step === "files" && delivery.restoreUploads;
    if (order.data.step !== "review" && !restoring) {
      // Older drafts could queue a package while leaving the materials step.
      const calendar = { ...order.data, answers: { ...order.data.answers } };
      if (calendar.step === "files") {
        move(calendar, 1, minskNow(clock()), materialsEnabled);
        calendar.page += 1;
      }
      if (await store.finishClientMaterials(order, null, calendar)) {
        await discardPrompts(chatId, delivery.messageIds);
        await show(chatId, { applicationId: id });
      }
      return;
    }
    if (restoring && delivery.filesSent === 0 && order.data.files.some((file) => visibleUploadMessage(file) != null)) {
      // Calendar cleanup can still be in flight when the client presses Back.
      await discardMaterialMessages(order, { hideUploads: true });
      const latest = await store.application(id);
      if (latest?.data.clientMaterials?.leaseUntil !== delivery.leaseUntil) return;
      order = latest;
    }
    const attempt = deliveryAttempt(order, "materials");
    let next = { ...delivery, dueAt: epoch(), sendState: null };
    let draft = null;
    let unavailable = false;
    let delay = 0;
    try {
      if (delivery.filesSent === order.data.files.length) {
        const lastPart = Math.max(...delivery.messageIds);
        await show(chatId, { fresh: (order.panel_id ?? 0) < lastPart, notice: delivery.notice, applicationId: id,
          uploadRestore: restoring });
        if (restoring) next = null;
        else next.dueAt = null;
      } else {
        const request = { api, ship: attempt.ship, order, offset: delivery.filesSent, groupSize: delivery.groupSize };
        const part = restoring ? await restoreUploadPart(request)
          : await sendMaterialPart({ ...request, makeFile: makeMaterialFile, chatId, preview: true });
        unavailable = !restoring && part.unavailable === true;
        next = unavailable ? null : {
          ...next,
          filesSent: delivery.filesSent + part.count,
          groupSize: part.groupSize,
          messageIds: [...delivery.messageIds, ...part.messages.map((message) => message.message_id)],
        };
        if (restoring && part.unavailable) next.notice = "Часть материалов не удалось показать. Файлы сохранены в анкете.";
        if (restoring && part.messages.length) {
          const files = [...order.data.files];
          for (const [index, message] of part.messages.entries()) {
            const position = delivery.filesSent + index;
            files[position] = { ...files[position], sourceRemoved: true, restoredMessageId: message.message_id };
          }
          draft = { ...order.data, files };
        }
      }
    } catch (error) {
      delay = Math.max(error.parameters?.retry_after ?? 0, 5);
      next = { ...delivery, dueAt: attempt.uncertain ? null : epoch() + delay,
        sendState: attempt.uncertain ? "uncertain" : null };
      if (!attempt.uncertain) {
        console.warn("Пакет клиента ожидает повторной отправки", id, error.code);
      }
    }
    if (restoring && delivery.filesSent === order.data.files.length) {
      // Publishing warnings under the restored counter can update the draft version.
      const latest = await store.application(id);
      if (latest?.data.clientMaterials?.leaseUntil !== delivery.leaseUntil) return;
      order = latest;
    }
    if (unavailable) {
      return finishMaterialsAtReview(order, null, "Не удалось собрать пакет материалов. Вложения сохранены в анкете.");
    }
    if (attempt.uncertain && !restoring) {
      return finishMaterialsAtReview(order, next, "Доставка пакета не подтверждена. Вложения сохранены в анкете.");
    }
    if (!await store.finishClientMaterials(order, next, draft)) return;
    if (attempt.uncertain) {
      return show(chatId, { applicationId: id, notice: "Доставка пакета не подтверждена. Вложения сохранены в анкете." });
    }
    if (next?.dueAt != null) await queueClientMaterials(id, delay);
  }

  function summaryButtons(order, contact, side) {
    const rows = [[contact]];
    if (side === "client") rows.push([button("Новый заказ", "✨", `new-order:${order.id}`, BUTTON_ACCENT)]);
    if (side === "performer") {
      const acceptance = order.data.acceptance
        ? { text: "✅ Подтверждение отправлено", disabled: {}, style: "success" }
        : { text: "Подтвердить получение", callback_data: `accept:${order.id}`, style: BUTTON_ACCENT };
      rows.push([acceptance]);
    }
    return rows;
  }

  async function sendIllustratedSummary(order, recipient, contact, side) {
    const { text, entities } = orderSummary(order, side === "client");
    const instruction = contact.url
      ? `Чтобы открыть личный чат, нажмите «${contact.text.slice("💬 ".length)}» под этой сводкой.`
      : "Чтобы отправить сообщение, нажмите «Написать через бота» под этой сводкой.";
    const body = `${text}\n\n${instruction}`;
    const rows = summaryButtons(order, contact, side);
    if (!summaryPhoto) return send(recipient, body, rows, entities);
    const target = { chat_id: recipient, reply_markup: { inline_keyboard: rows } };
    const html = summaryHtml(body, entities);
    if (body.length <= PHOTO_CAPTION_LIMIT) {
      try {
        return await api.sendPhoto({ ...target, photo: summaryPhoto(), caption: html,
          parse_mode: "HTML", show_caption_above_media: false });
      } catch (error) {
        if (!summaryCaptionRejected(error)) throw error;
      }
    }
    // Rich messages retain the illustration and all answers when a photo caption would be too short.
    return api.sendRichMessage({
      ...target,
      rich_message: {
        html: `<img src="tg://photo?id=summary"/><p>${html.replaceAll("\n", "<br>")}</p>`,
        media: [{ id: "summary", media: { type: "photo", media: summaryPhoto() } }],
      },
    });
  }

  async function deliverPerformerSummary(input) {
    const id = input?.id;
    if (!positiveId(id)) return;
    const order = await store.claimPerformerSummary(id, epoch());
    if (!order) return;
    const delivery = order.data.performerSummary;
    const next = { ...delivery, waitingForStart: false };
    const attempt = deliveryAttempt(order, "performer");
    const { ship } = attempt;
    let messages = [];
    let markupUpdated = false;
    try {
      if ((next.filesSent ?? 0) < order.data.files.length) {
        const part = await sendMaterialPart({ api, ship, makeFile: makeMaterialFile, order, chatId: delivery.recipientId,
          summaryId: next.messageId, offset: next.filesSent ?? 0, groupSize: next.groupSize });
        next.filesSent = (next.filesSent ?? 0) + part.count;
        next.groupSize = part.groupSize;
        messages = part.messages;
      } else if (next.messageId == null) {
        const summary = await sendFinalSummary(order, delivery.recipientId, "performer", ship);
        next.messageId = summary.message_id;
        messages = [summary];
        markupUpdated = Boolean(order.data.acceptance?.markupPending);
      } else if (order.data.acceptance?.markupPending) {
        await refreshFinalContact(order, next.recipientId, next.messageId);
        markupUpdated = true;
      }
    } catch (error) {
      if (attempt.uncertain) {
        await store.finishPerformerSummary(order, { ...delivery, dueAt: null, sendState: "uncertain" });
        return;
      }
      if (missingSummary(error) && delivery.messageId != null) {
        if (await store.finishPerformerSummary(order, { ...delivery, messageId: null, dueAt: epoch() })) {
          await queuePerformerSummary(id);
        }
        return;
      }
      const waitingForStart = error.code === 403
        || (error.code === 400 && /chat not found/i.test(error.description ?? ""));
      const delay = Math.max(error.parameters?.retry_after ?? 0, waitingForStart ? 300 : 30);
      if (await store.finishPerformerSummary(order, { ...delivery, dueAt: epoch() + delay, waitingForStart })) {
        await queuePerformerSummary(id, delay);
      }
      console.warn("Доставка исполнителю отложена", id, error.code);
      return;
    }
    const more = (next.filesSent ?? 0) < order.data.files.length || next.messageId == null
      || (order.data.acceptance?.markupPending && !markupUpdated);
    const saved = await store.finishPerformerSummary(order, { ...next, dueAt: more ? epoch() : null },
      { chatId: delivery.recipientId, targetId: order.client_id, side: "owner", messages }, markupUpdated);
    if (saved && more) await queuePerformerSummary(id);
    if (saved && order.due_at != null && delivery.messageId == null && next.messageId != null
        && delivery.recipientId === (order.data.ownerRecipientId ?? owner)) {
      await queueDelivery(id);
    }
  }

  async function deliverReceipt(input) {
    const id = input?.id;
    if (!positiveId(id)) return;
    const order = await store.claimReceipt(id, epoch());
    if (!order) return;
    const receipt = { ...order.data.receipt, leaseUntil: 0 };
    const chatId = order.client_id;
    const targetId = order.data.performerSummary?.recipientId ?? order.data.ownerRecipientId ?? owner;
    const isSummary = receipt.summaryMessageId == null;
    const attempt = deliveryAttempt(order, "client");
    const { ship } = attempt;
    let messages = [];
    let delay = 0;
    try {
      if (isSummary) {
        const sent = await sendFinalSummary(order, chatId, "client", ship);
        messages = [sent];
        receipt.summaryMessageId = sent.message_id;
        if (staffPlacedOrder(order)) receipt.dueAt = null;
      } else {
        if (!staffPlacedOrder(order)) {
          const sent = await ship(() => api.sendMessage({
            chat_id: chatId,
            text: `Исполнитель получил заявку №${id}. Срок и предоплату он подтвердит в переписке.`,
            reply_parameters: { message_id: receipt.summaryMessageId, allow_sending_without_reply: true },
          }));
          messages = [sent];
          receipt.confirmationMessageId = sent.message_id;
        }
        receipt.dueAt = null;
      }
    } catch (error) {
      if (attempt.uncertain) {
        await store.finishReceipt(order, { ...receipt, dueAt: null, sendState: "uncertain" });
        return;
      }
      delay = Math.max(error.parameters?.retry_after ?? 0, error.code === 403 ? 300 : 5);
      console.warn("Подтверждение заявки отложено", id, error.code);
    }
    if (receipt.dueAt != null) receipt.dueAt = epoch() + delay;
    if (!await store.finishReceipt(order, receipt, { chatId, targetId, side: "client", messages })) return;
    if (receipt.dueAt != null) await queueReceipt(id, delay);
    // The summary stays in the chat when a client starts another order.
    if (isSummary && messages.length) {
      const delivery = order.data.performerSummary;
      if (delivery?.recipientId === chatId && delivery.dueAt != null && delivery.messageId == null) {
        await queuePerformerSummary(id);
      } else if (chatId === (order.data.ownerRecipientId ?? owner)) {
        await queueDelivery(id);
      }
      if (order.panel_id === receipt.reviewPanelId && await store.setPanel(order, null, null, null)) {
        await discardPrompts(chatId, [receipt.reviewPanelId, order.data.reviewImageId], receipt.reviewPanelId);
      }
    }
  }

  async function deliverOrder(input) {
    const id = input?.id;
    if (!positiveId(id)) return;
    const order = await store.claim(id, epoch(), owner);
    if (!order) return;
    // Older submissions may still have a pending owner copy for the performer's chat.
    if (order.summary_id == null && sharesWorkingSummary(order.client_id, order.data)) {
      await store.finishDelivery(order, { dueAt: null });
      return;
    }
    const recipient = order.data.ownerRecipientId ?? owner;
    let summaryId = order.summary_id;
    const performerDelivery = order.data.performerSummary;
    let filesSent = performerDelivery?.recipientId === recipient
      ? Math.max(order.files_sent, performerDelivery.filesSent ?? 0) : order.files_sent;
    let groupSize = order.data.ownerMaterialGroupSize;
    const attempt = deliveryAttempt(order, "owner");
    const { ship } = attempt;
    let messages = [];
    try {
      if (filesSent < order.data.files.length) {
        const part = await sendMaterialPart({ api, ship, makeFile: makeMaterialFile, order, chatId: recipient,
          summaryId, offset: filesSent, groupSize });
        filesSent += part.count;
        groupSize = part.groupSize;
        messages = part.messages;
      } else if (summaryId == null) {
        const summary = await sendFinalSummary(order, recipient, "owner", ship);
        summaryId = summary.message_id;
        messages = [summary];
      }
    } catch (error) {
      if (attempt.uncertain) {
        await store.finishDelivery(order, { dueAt: null, sendState: "uncertain" });
        return;
      }
      if (missingSummary(error) && summaryId != null) {
        if (await store.finishDelivery(order, { summaryId: null, dueAt: epoch() })) await queueDelivery(id);
        return;
      }
      const delay = Math.max(error.parameters?.retry_after ?? 0, error.code === 403 ? 300 : 30);
      if (await store.finishDelivery(order, { dueAt: epoch() + delay })) await queueDelivery(id, delay);
      console.warn("Доставка заявки отложена", id, error.code);
      return;
    }

    const more = filesSent < order.data.files.length || summaryId == null;
    const saved = await store.finishDelivery(order,
      { summaryId, filesSent, groupSize, summaryImagePending: false, dueAt: more ? epoch() : null },
      { chatId: recipient, targetId: order.client_id, side: "owner", messages });
    if (saved && more) await queueDelivery(id);
  }

  async function advancePendingChoices() {
    for (const { id } of await store.dueChoices(clock())) await queueChoice(id);
  }

  async function finishPendingClipUploads() {
    const now = clock();
    for (const { id } of await store.dueClipUploads(now)) await queueClipUploads(id, now);
  }

  async function deliverPendingClientMaterials() {
    for (const { id } of await store.dueClientMaterials(epoch())) await queueClientMaterials(id);
  }

  async function deliverPendingOrders() {
    for (const { id } of await store.due(epoch(), owner)) await queueDelivery(id);
  }

  async function deliverPendingReceipts() {
    for (const { id } of await store.dueReceipts(epoch())) await queueReceipt(id);
  }

  async function deliverPendingPerformerSummaries() {
    for (const { id } of await store.duePerformerSummaries(epoch())) await queuePerformerSummary(id);
  }

  return {
    message, callback, advanceChoice, advancePendingChoices, finishClipUploads, finishPendingClipUploads,
    deliverClientMaterials, deliverPendingClientMaterials,
    refreshFinalContact, deliverOrder, deliverPendingOrders, deliverReceipt, deliverPendingReceipts,
    deliverPerformerSummary, deliverPendingPerformerSummaries,
  };
}
