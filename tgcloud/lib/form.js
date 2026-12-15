import { MATERIALS_STEP_ENABLED } from "./config.js";
import { materialCounts, MATERIAL_LIMIT_TEXT } from "./materials.js";

export const SERVICES = {
  mp3: { name: "Песня в MP3", label: "Песня в MP3", icon: "🎧", BYN: 70, RUB: 2000 },
  photo: { name: "Песня + видео с одной фотографией", label: "Песня + 1 фото", icon: "🖼", BYN: 95, RUB: 3000 },
  clip: { name: "Песня + клип из фото и видео", label: "Песня + клип", icon: "🎬", BYN: 120, RUB: 3800 },
  cartoon: { name: "Мультфильм + песня", label: "Мультфильм + песня", icon: "🎞" },
  slideshow: { name: "Отдельный ролик из фото", label: "Ролик из фото", icon: "📷" },
};

export const DURATIONS = {
  short: { name: "1–1,5 мин", icon: "⏱", BYN: 85, RUB: 2800 },
  medium: { name: "1,5–2 мин", icon: "⏱", BYN: 120, RUB: 3400 },
  long: { name: "2–2,5 мин", icon: "⏱", BYN: 150, RUB: 4200 },
  extra: { name: "2,5–3 мин", icon: "⏱", BYN: 180, RUB: 5000 },
};

const CURRENCIES = {
  BYN: { name: "BYN", label: "Белорусские руб.", icon: "🇧🇾" },
  RUB: { name: "₽", label: "Российские руб.", icon: "🇷🇺" },
};
const SPEEDS = {
  normal: { name: "Обычный — 1–2 недели", icon: "🗓" },
  urgent: { name: "Срочный — за день", icon: "⚡" },
};
export const OPTIONS = { service: SERVICES, duration: DURATIONS, currency: CURRENCIES, speed: SPEEDS };
export const BUTTON_ACCENT = "danger";
export const OCCASIONS = {
  birthday: { label: "День рождения", icon: "🎂" },
  jubilee: { label: "Юбилей", icon: "🎊" },
  anniversary: { label: "Годовщина", icon: "💞" },
  wedding: { label: "Свадьба", icon: "💍" },
  new_year: { label: "Новый год", icon: "🎄" },
  corporate: { label: "Для корпоратива", icon: "🥂" },
  graduation: { label: "Выпускной", icon: "🎓" },
  love: { label: "Признание в любви", icon: "💌" },
  thanks: { label: "Благодарность", icon: "💐" },
  newborn: { label: "Рождение ребёнка", icon: "👶" },
  mothers_day: { label: "День матери", icon: "🌷" },
  womens_day: { label: "8 Марта", icon: "🌸" },
  valentines_day: { label: "День влюблённых", icon: "💘" },
  teachers_day: { label: "День учителя", icon: "📚" },
  fathers_day: { label: "День отца", icon: "🧡" },
  february_23: { label: "23 Февраля", icon: "⭐" },
  proposal: { label: "Руки и сердца", icon: "💎" },
  retirement: { label: "Проводы на пенсию", icon: "🌿" },
  housewarming: { label: "Новоселье", icon: "🏠" },
  reunion: { label: "Встреча после разлуки", icon: "🤗" },
  apology: { label: "Извинение", icon: "🕊️" },
  remembrance: { label: "В память о близком", icon: "🕯️" },
  none: { label: "Просто так", icon: "✨" },
};
export const WISH_STYLES = {
  ballad: { label: "Лирическая", icon: "💞" },
  pop: { label: "Поп", icon: "🎤" },
  dance: { label: "Танцевальная", icon: "💃" },
  rhythmic: { label: "Ритмичная", icon: "🥁" },
  acoustic: { label: "Акустика", icon: "🎼" },
  rock: { label: "Рок", icon: "🎸" },
  hiphop: { label: "Рэп / хип-хоп", icon: "🎧" },
  electronic: { label: "Электронная", icon: "🎛️" },
  chanson: { label: "Шансон", icon: "🎙️" },
  jazz: { label: "Джаз", icon: "🎷" },
  rnb: { label: "R&B", icon: "🎹" },
  classical: { label: "Классика", icon: "🎻" },
};
export const TEXT_FIELDS = {
  occasion: [200, `🎉 Какой повод для заказа? Если повода нет, нажмите кнопку «${OCCASIONS.none.label}» или напишите свой повод ниже.`],
  recipient: [200, "Для кого заказ? Напишите, кому посвящается песня и кем вам приходится этот человек?"],
  story: [1400, "Опишите историю, события, людей, фразы или детали для песни?"],
  wishes: [650, "Какое настроение, стиль или музыка вам нравятся? Можно оставить ссылки на примеры. Можно пропустить."],
};
export const TEXT_KEYBOARD_HINTS = {
  occasion: `👆Напишите свой повод - до ${TEXT_FIELDS.occasion[0]} знаков👆`,
  recipient: `👆Отправьте ответ сообщением - до ${TEXT_FIELDS.recipient[0]} знаков👆`,
  story: `👆Отправьте ответ сообщением - до ${TEXT_FIELDS.story[0]} знаков👆`,
  wishes: `👆Отправьте ответ сообщением - до ${TEXT_FIELDS.wishes[0]} знаков👆`,
};
export const REVIEW_HEADING = "Обязательно проверьте заявку перед отправкой";

const MONTHS = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];
const TERMS = [
  "<b>🎁 Здравствуйте!</b> Здесь можно заказать песню, мультфильм или ролик из фото.",
  "📋 <b>Условия заказа</b>:",
  "💳 <b>Предоплата</b> — 50%.",
  "📅 <b>Срок изготовления</b> — 1–2 недели.\n⚡ <b>Срочный заказ за день</b> — +30 BYN / +1000 ₽.",
  "✍️ <b>Согласование песни</b>\nТекст высылаю на согласование в течение недели. Для срочных заказов договариваемся о сроке отдельно.",
  "🎙 <b>Озвучка</b>\nПесни только с озвучкой. Минусовку не делаю.",
  "🎨 <b>Внешность в мультфильме</b>\nПерсонажи могут отличаться от фотографий. Сходство на 100% не гарантируется.",
  "📨 <b>Заявка и дедлайн</b>\nОтветы и материалы получит исполнитель. После получения заявки он подтвердит, сможет ли выполнить её к вашему дедлайну.",
].join("\n\n");

export const newDraft = () => ({
  step: "terms", page: 0, answers: {}, files: [],
  dateView: null, calendarMode: "days",
  lastTextId: 0, clearedFilesAt: 0,
});

const two = (n) => String(n).padStart(2, "0");
const isoDate = (year, month, day) => `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
const displayDate = (iso) => iso.split("-").reverse().join(".");
const rateLabel = ({ name, BYN, RUB }) => BYN == null ? name : `${name} — ${BYN} BYN / ${RUB} ₽`;
const range = (start, end) => Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
const rowsOf = (items, width) => range(0, Math.ceil(items.length / width))
  .map((i) => items.slice(i * width, (i + 1) * width));

export function minskNow(timestamp = Date.now()) {
  const day = new Date(timestamp + 3 * 3600_000).toISOString().slice(0, 10);
  const [year, month] = day.split("-").map(Number);
  return { day, year, month };
}

export function button(label, icon, action = "noop", style) {
  return { text: label ? `${icon} ${label}` : icon, callback_data: action, ...(style && { style }) };
}

export function hasMaterialsStep(service, materialsEnabled = MATERIALS_STEP_ENABLED) {
  return materialsEnabled && Object.hasOwn(SERVICES, service);
}

export function usesSongAttachments(service) {
  return service === "mp3" || service === "clip";
}

function route(draft, materialsEnabled) {
  const service = draft.answers.service;
  return [
    "terms", "service", ...(service === "cartoon" ? ["duration"] : []),
    "currency", "speed", "occasion", "recipient", "story", "wishes",
    ...(draft.step === "files" || hasMaterialsStep(service, materialsEnabled) ? ["files"] : []), "date", "review",
  ];
}

export function clearFiles(draft) {
  draft.clearedFilesAt = Math.max(draft.clearedFilesAt, ...draft.files.map((file) => file.source));
  draft.files = [];
}

export function move(draft, direction, now, materialsEnabled = MATERIALS_STEP_ENABLED) {
  const steps = route(draft, materialsEnabled);
  const step = steps[steps.indexOf(draft.step) + direction];
  if (!step) return;
  draft.step = step;
  if (direction < 0) {
    if (step === "service") draft.serviceBeforeBack = draft.answers.service;
    if (step === "files") clearFiles(draft);
    delete draft.answers[step];
  }
  if (step === "date") {
    delete draft.answers.time;
    const chosen = draft.answers.date > now.day ? draft.answers.date : now.day;
    draft.dateView = chosen.split("-").slice(0, 2).map(Number);
    draft.calendarMode = "days";
  }
}

export function nextError(draft, now) {
  const { step, answers } = draft;
  if (step === "occasion" && !answers.occasion) {
    return "Сначала нажмите кнопку с поводом или введите ответ в поле ниже";
  }
  if ((step === "recipient" || step === "story") && !answers[step]) {
    return "Сначала нажмите кнопку «Просто так» или введите ответ в поле ниже";
  }
  if (Object.hasOwn(OPTIONS, step) && !answers[step]) {
    return "Сначала выберите или введите ответ.";
  }
  if (step !== "date" && step !== "review") return null;
  if (!answers.date) return "Сначала выберите дату в календаре.";
  if (answers.date <= now.day) return "Сегодня и прошедшие даты недоступны. Выберите новую дату в календаре.";
  return null;
}

function monthHasAvailableDates(year, month, today) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return isoDate(year, month, lastDay) > today;
}

function calendarPage(draft, now) {
  const [year, month] = draft.dateView;
  const selected = draft.answers.date;
  let text = "К какой дате нужна готовая работа?";
  if (selected) text += `\nВыбрано — ${displayDate(selected)}`;
  const blank = button("", "\u2800");
  const yearHeading = [
    year > now.year ? button("", "◀", `year:${year - 1}`) : blank,
    button(String(year), "📆"),
    year < 9999 ? button("", "▶", `year:${year + 1}`) : blank,
  ];
  if (draft.calendarMode === "months") {
    const months = MONTHS.map((label, i) => {
      const number = i + 1;
      if (!monthHasAvailableDates(year, number, now.day)) return button(label, "×");
      return button(label, number === month ? "✅" : "●", `month:${year}:${number}`);
    });
    return [text + "\nВыберите месяц.", [yearHeading, ...rowsOf(months, 3)]];
  }

  const [prevYear, prevMonth] = month === 1 ? [year - 1, 12] : [year, month - 1];
  const [nextYear, nextMonth] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const previous = monthHasAvailableDates(prevYear, prevMonth, now.day)
    ? button("", "◀", `month:${prevYear}:${prevMonth}`) : blank;
  const next = nextYear <= 9999 ? button("", "▶", `month:${nextYear}:${nextMonth}`) : blank;
  const monthHeading = [previous, button(MONTHS[month - 1], "📅", "months"), next];
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]
    .map((day, i) => button(day, i >= 5 ? "•" : "·", "noop", i >= 5 ? "danger" : "primary"));
  const offset = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = range(0, Math.ceil((offset + days) / 7) * 7).map((i) => {
    const day = i - offset + 1;
    const style = i % 7 >= 5 ? "danger" : "primary";
    // Telegram drops buttons with empty text. U+2800 renders as a blank cell.
    if (day < 1 || day > days) return button("", "\u2800", "noop", style);
    const iso = isoDate(year, month, day);
    if (iso <= now.day) return button(String(day), "×", "noop", style);
    const action = `date:${iso}`;
    if (iso === selected || draft.pending?.action === action) return button(String(day), "✅", action, "success");
    return button(String(day), "●", action, style);
  });
  return [text + "\nМеняйте месяц и год стрелками или нажмите на месяц для выбора из списка.",
    [yearHeading, monthHeading, weekdays, ...rowsOf(cells, 7)]];
}

export function selectDate(draft, action, now) {
  const [command, value, number] = action.split(":");
  if (command === "months") {
    draft.calendarMode = "months";
    draft.dateView = [now.year, now.month];
    return true;
  }
  if (command === "days" || command === "years") {
    draft.calendarMode = "days";
    delete draft.answers.date;
    return true;
  }
  if (command === "date") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value <= now.day) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) return false;
    const [year, month] = value.split("-").map(Number);
    if (draft.dateView[0] !== year || draft.dateView[1] !== month) return false;
    draft.answers.date = value;
    return true;
  }
  const year = Number(value);
  if (!Number.isInteger(year) || year < now.year || year > 9999) return false;
  if (command === "year") {
    const month = year === now.year ? Math.max(now.month, draft.dateView[1]) : draft.dateView[1];
    draft.dateView = [year, month];
    return true;
  }
  const month = Number(number);
  if (command !== "month" || !Number.isInteger(month) || month < 1 || month > 12
      || !monthHasAvailableDates(year, month, now.day)) return false;
  draft.dateView = [year, month];
  draft.calendarMode = "days";
  return true;
}

const money = (amount, currency) => `${String(amount).replace(".", ",")} ${CURRENCIES[currency].name}`;

export function orderQuote(draft) {
  const a = draft.answers;
  const service = SERVICES[a.service];
  const duration = a.service === "cartoon" ? DURATIONS[a.duration] : null;
  const rate = (duration ?? service)[a.currency];
  const urgent = a.speed === "urgent";
  const extra = urgent ? (a.currency === "BYN" ? 30 : 1000) : 0;
  const surcharge = extra ? money(extra, a.currency) : "";
  const price = rate == null
    ? `По согласованию${extra ? ` + ${surcharge} за срочность` : ""}`
    : `${money(rate + extra, a.currency)}${extra ? ` (включая ${surcharge} за срочность)` : ""}`;
  const deposit = rate == null ? "50% после согласования стоимости" : money((rate + extra) / 2, a.currency);
  return { price, deposit };
}

export function summary(draft, heading, contact) {
  const a = draft.answers;
  const service = SERVICES[a.service];
  const duration = a.service === "cartoon" ? DURATIONS[a.duration] : null;
  const urgent = a.speed === "urgent";
  const { price, deposit } = draft.quote ?? orderQuote(draft);
  const groups = [
    [
      ["🎁 Услуга", `${service.name}${duration ? `, ${duration.name}` : ""}`],
      ["📅 Срок создания песни", `${displayDate(a.date)}${a.time ? ` в ${a.time} по Минску` : ""}`],
      ["⏱️ Заказ", urgent ? "срочный за день" : "обычный"],
    ],
    [
      ["💰 Цена", price],
      ["💳 Предоплата", deposit],
      ["💱 Валюта", CURRENCIES[a.currency].name],
    ],
    [
      ["🎉 Повод", a.occasion],
      ["👤 Для кого", a.recipient],
    ],
    [
      ["📝 История", a.story],
      ["🎵 Пожелания", a.wishes || "не указаны", "\n"],
      ["📎 Материалы", String(draft.files.length)],
    ],
  ];
  if (contact) groups.unshift([["👤 Клиент", contact]]);

  let text = heading ? `${heading}\n\n` : "";
  const entities = heading ? [{ type: "bold", offset: 0, length: heading.length }] : [];
  for (const [index, group] of groups.entries()) {
    if (index > 0) text += "\n\n┄┄┄┄┄┄┄┄\n\n";
    for (const [line, [label, value, gap = ""]] of group.entries()) {
      const answer = value ?? "не указано";
      if (line > 0) text += "\n";
      text += `${gap}${label} — `;
      entities.push({ type: "bold", offset: text.length, length: answer.length });
      text += answer;
    }
  }
  return { text, entities };
}

export function render(application, now, { reviewHeading = REVIEW_HEADING } = {}) {
  const draft = application.data;
  const { step, answers } = draft;
  const home = [button("В начало", "🏠", "home")];
  if (step === "sent") {
    return [`Заявка №${application.id} сохранена. Исполнитель свяжется с вами, чтобы подтвердить сроки и предоплату.`,
      [[button("Новый заказ", "✨", "new", BUTTON_ACCENT)], home]];
  }
  if (step === "terms") return [TERMS, [[button("Принимаю условия", "🤝", "next", BUTTON_ACCENT)]]];

  let text;
  let rows = [];
  let entities;
  if (Object.hasOwn(OPTIONS, step)) {
    text = {
      service: "Что хотите заказать?", duration: "Выберите длительность мультфильма.",
      currency: "В какой валюте удобнее оплатить?",
      speed: "Выберите обычный или срочный заказ. Доплата за срочность — 30 BYN / 1000 ₽.",
    }[step];
    if (step === "service") {
      text += "\n\n" + [
        ...["mp3", "photo", "clip"].map((key) => rateLabel(SERVICES[key])),
        "Мультфильм + песня — цена зависит от длительности.",
        "Отдельный ролик из фото — цена по согласованию.",
      ].map((line) => `• ${line}`).join("\n");
    }
    if (step === "duration") {
      text += "\n\n" + Object.values(DURATIONS)
        .map((option) => `${option.icon} ${rateLabel(option)}`).join("\n");
    }
    rows = Object.entries(OPTIONS[step]).map(([key, option]) => {
      const label = option.label ?? rateLabel(option);
      return [button(label, option.icon, `option:${key}`, BUTTON_ACCENT)];
    });
  } else if (Object.hasOwn(TEXT_FIELDS, step)) {
    const [limit, prompt] = TEXT_FIELDS[step];
    const hint = `Отправьте ответ сообщением, до ${limit} знаков.`;
    text = Object.hasOwn(TEXT_KEYBOARD_HINTS, step) ? prompt : `${prompt}\n${hint}`;
    if (step === "occasion") {
      const { none, ...standard } = OCCASIONS;
      const occasionButton = (key, option) => button(option.label, option.icon, `occasion:${key}`, BUTTON_ACCENT);
      const choices = Object.entries(standard).map(([key, option]) => occasionButton(key, option));
      rows = rowsOf(choices, 2);
      rows.push([occasionButton("none", none)]);
    }
    if (step === "recipient" || step === "story") {
      const { label, icon } = OCCASIONS.none;
      rows.push([button(label, icon, `${step}:none`, BUTTON_ACCENT)]);
    }
    if (answers[step]) text += `\n\nВаш ответ — ${answers[step]}`;
    if (step === "wishes") {
      const choices = Object.entries(WISH_STYLES).map(([key, option]) =>
        button(option.label, option.icon, `wishes:${key}`, BUTTON_ACCENT));
      rows = rowsOf(choices, 2);
      rows.push([button("Пропустить", "⏭️", "wishes:skip", BUTTON_ACCENT)]);
      if (answers.wishes) rows.push([button("Убрать пожелания", "🗑", "clear")]);
    }
  } else if (step === "files") {
    const { photosAndDocuments, videos, total } = materialCounts(draft.files);
    text = "Прикрепите фотографии, видео или документы, например текст песни в TXT или PDF. " + MATERIAL_LIMIT_TEXT;
    if (usesSongAttachments(answers.service)) text += " Для этого воспользуйтесь скрепкой ниже, как показано на рисунке.";
    text += "\nЧтобы сохранить оригинальный формат и качество, выберите „Отправить как файл“.";
    text += "\nМатериалы можно отправить исполнителю позже в личном диалоге.";
    text += `\n\nФото и документы — ${photosAndDocuments}\nВидео — ${videos}\nВсего — ${total}`;
    if (draft.files.length) rows.push([button("Убрать материалы", "🗑", "clear")]);
  } else if (step === "date") {
    [text, rows] = calendarPage(draft, now);
  } else {
    ({ text, entities } = summary(draft, reviewHeading));
    text += "\n\nАнкета принята. Отправьте анкету исполнителю. Исполнитель подтвердит, сможет ли он выполнить работу к указанному сроку.";
  }
  const back = button("Вернуться", "↩", "back");
  let navigation = [back];
  if (Object.hasOwn(TEXT_FIELDS, step) || step === "files") {
    navigation.push(button("Дальше", "➡", "next"));
  }
  if (step === "review") navigation = [back, button("Отправить заявку", "📨", "submit", BUTTON_ACCENT)];
  if (step === "date" && draft.calendarMode !== "days") navigation = [button("Вернуться к календарю", "↩", "days")];
  return [text, [...rows, navigation, home], entities];
}
