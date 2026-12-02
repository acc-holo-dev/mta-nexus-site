import type { Locale } from "../../lib/i18n";

const en = {
  title: "Publication moderation",
  description:
    "Review the full text and author context. Publish or archive the saved version with a recorded reason.",
  detail: "Review publication",
  search: "Title, text or author",
  author: "Exact author username",
  status: "Publication status",
  type: "Publication type",
  all: "All",
  draft: "Draft",
  published: "Published",
  archived: "Archived",
  apply: "Apply filters",
  reset: "Clear filters",
  latest: "Latest saved results",
  older: "Older results",
  history: "Recorded moderation decisions",
  historyScope:
    "This history shows retained publication and archive decisions. Author edits are outside its scope.",
  noHistory: "No retained moderation decisions on this page.",
  empty: "No matching publications.",
  unavailable: "Moderation data could not be loaded. Reload the saved version.",
  unavailableHint:
    "A temporary load failure is not an empty moderation queue. Reload the saved version after the service recovers.",
  invalid: "Invalid filters or continuation. Reload the latest saved results.",
  denied: "A current administrator or moderator role is required.",
  deniedHint:
    "Sign in with an account that holds a current administrator or moderator role, or switch workspace context.",
  signIn: "Sign in",
  loading: "Loading moderation workspace…",
  back: "Back to moderation",
  publicPage: "Open public publication",
  body: "Publication text",
  updated: "Saved version updated",
  created: "Created",
  reason: "Recorded reason",
  unknown: "No recorded value",
  publish: "Publish",
  archive: "Archive",
  saved: "The decision was saved. Reload the current version before another decision.",
  reload: "Reload saved version",
  decisionFailedDescription:
    "A failed decision is not a recorded moderation outcome. Reload the saved version before retrying.",
  uncertain: "The decision could not be confirmed. Reload saved state before retrying.",
  changed: "The publication changed. Reload and review the current version.",
  large:
    "This legacy text exceeds the full-preview limit. Publishing is blocked until the author shortens it. Archiving remains available.",
  already: "The publication already has the requested state.",
  rate: "Too many moderation requests. Try again shortly.",
  reports: "Community reports",
  currentPassword: "Current password",
  currentPasswordHelp: "Confirm with your account password. A live session alone is not enough.",
  freshAuthRequired:
    "The current password was missing or incorrect. Enter it again to repeat the decision.",
};
const ru: Record<keyof typeof en, string> = {
  title: "Модерация публикаций",
  description:
    "Проверьте полный текст и сведения об авторе. Опубликуйте или архивируйте сохранённую версию с записью причины.",
  detail: "Проверка публикации",
  search: "Заголовок, текст или автор",
  author: "Точный логин автора",
  status: "Статус публикации",
  type: "Тип публикации",
  all: "Все",
  draft: "Черновик",
  published: "Опубликовано",
  archived: "В архиве",
  apply: "Применить фильтры",
  reset: "Сбросить фильтры",
  latest: "Новые сохранённые результаты",
  older: "Более старые результаты",
  history: "Записанные решения модерации",
  historyScope:
    "В истории показаны сохранённые решения о публикации и архивации. Авторские правки сюда не входят.",
  noHistory: "На этой странице нет сохранённых решений модерации.",
  empty: "Подходящих публикаций нет.",
  unavailable: "Не удалось загрузить данные модерации. Загрузите сохранённую версию.",
  unavailableHint:
    "Временный сбой загрузки — это не пустая очередь модерации. Загрузите сохранённую версию после восстановления сервиса.",
  invalid: "Некорректные фильтры или продолжение. Загрузите новые сохранённые результаты.",
  denied: "Нужна действующая роль администратора или модератора.",
  deniedHint:
    "Войдите под аккаунтом с действующей ролью администратора или модератора либо смените контекст кабинета.",
  signIn: "Войти",
  loading: "Загрузка кабинета модерации…",
  back: "К модерации",
  publicPage: "Открыть публичную публикацию",
  body: "Текст публикации",
  updated: "Обновление сохранённой версии",
  created: "Создано",
  reason: "Записанная причина",
  unknown: "Значение не записано",
  publish: "Опубликовать",
  archive: "Архивировать",
  saved: "Решение сохранено. Загрузите текущую версию перед следующим решением.",
  reload: "Загрузить сохранённую версию",
  decisionFailedDescription:
    "Неуспешное решение не записывает исход модерации. Загрузите сохранённую версию перед повтором.",
  uncertain: "Не удалось подтвердить решение. Загрузите сохранённое состояние перед повтором.",
  changed: "Публикация изменилась. Загрузите и проверьте текущую версию.",
  large:
    "Этот старый текст превышает лимит полного просмотра. Публикация заблокирована, пока автор не сократит текст. Архивация доступна.",
  already: "Публикация уже находится в нужном состоянии.",
  rate: "Слишком много запросов модерации. Попробуйте чуть позже.",
  reports: "Жалобы сообщества",
  currentPassword: "Текущий пароль",
  currentPasswordHelp: "Подтвердите паролем аккаунта. Одной активной сессии недостаточно.",
  freshAuthRequired:
    "Текущий пароль не указан или указан неверно. Введите его снова, чтобы повторить решение.",
};
export const moderationCopy = (locale: Locale) => (locale === "ru" ? ru : en);
export const moderationError = (locale: Locale, code: unknown) => {
  const copy = moderationCopy(locale);
  switch (code) {
    case "FORBIDDEN":
      return copy.denied;
    case "UNAUTHORIZED":
    case "ACTOR_ID_REQUIRED":
      return copy.signIn;
    case "ACTOR_CHANGED":
      return copy.changed;
    case "VALIDATION_ERROR":
    case "INVALID_CURSOR":
      return copy.invalid;
    case "CONTENT_STATE_CHANGED":
    case "CONFLICT":
      return copy.changed;
    case "CONTENT_ALREADY_IN_STATE":
      return copy.already;
    case "CONTENT_REVIEW_TOO_LARGE":
      return copy.large;
    case "RATE_LIMIT_EXCEEDED":
    case "RATE_LIMITED":
      return copy.rate;
    case "FRESH_AUTH_REQUIRED":
      return copy.freshAuthRequired;
    case "UNCONFIRMED":
      return copy.uncertain;
    default:
      return copy.unavailable;
  }
};
