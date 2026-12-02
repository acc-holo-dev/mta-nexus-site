import type { Locale } from "../../lib/i18n";

const copy = {
  en: {
    updates: "Library versions and updates",
    updatesLoading: "Loading library updates…",
    versions: "Choose a download version",
    moderation: "Resource moderation",
    decisionDocumentTitle: "Moderation decision",
    moderationLoading: "Loading resource moderation…",
    loadUnavailable: "Resource moderation is temporarily unavailable. Please try again.",
    loadUnavailableHint:
      "Retry reloads this moderation workspace only. A temporary load failure is not an empty review queue.",
    updatesLoadUnavailable: "Library updates are temporarily unavailable. Please try again.",
    updatesLoadUnavailableHint:
      "Retry reloads this updates page only. A temporary load failure is not an empty updates list.",
    versionsLoadUnavailable:
      "Library version selection is temporarily unavailable. Please try again.",
    versionsLoadUnavailableDescription:
      "A load failure is not an empty version list. Retry to fetch the current download preference and approved releases.",
    clearFilters: "Clear filters",
    moderationHistory: "Publication restrictions",
    all: "All resources",
    pinned: "Fixed version",
    unavailable: "Unavailable",
    latest: "Latest approved version",
    update_available: "Another approved release is available",
    selection_unavailable: "Your selected release is unavailable",
    choose: "Use this version",
    useLatest: "Use latest approved version",
    selected: "Selected version",
    selectNote:
      "This preference selects a download version. It does not confirm installation, create access, extend a license or change its server binding. Downloads always recheck current access and malware-scan evidence.",
    latestNote:
      "Latest mode follows the newest approved, clean publication. Fixed mode keeps your selected release until you change it. A withdrawn release is never silently replaced.",
    selectSaved: "Download preference confirmed.",
    saving: "Saving…",
    retrySame: "Retry the same request",
    reloadState: "Reload current state",
    pendingNote:
      "A request was sent. Confirm its result by retrying the same choice or reloading before making another choice.",
    pendingResource: "Resource for this request",
    pendingBuild: "Requested build",
    pendingHash: "Reviewed SHA-256",
    pendingSize: "Reviewed archive size (bytes)",
    empty: "No resources match this filter.",
    emptyHint:
      "Suspension and return-to-draft decisions appear here when they affect this resource.",
    moderationHistoryEmpty: "No publication restrictions recorded yet.",
    emptyInventory: "Your library has no resources yet.",
    emptyInventoryHint:
      "Resources you acquire appear here with their update and version preference state.",
    emptyFiltered: "No resources match this filter.",
    emptyFilteredHint: "Try another filter or show all library resources.",
    noVersions: "No approved version is currently available.",
    noVersionsHint:
      "An empty version list is not a load failure. Approved publications appear here when available.",
    privateResource: "Resource unavailable",
    back: "Back",
    library: "Library",
    previous: "Previous",
    next: "Next",
    page: "Page",
    of: "of",
    reason: "Reason visible to the publisher",
    suspend: "Suspend resource",
    release: "Return to draft",
    history: "Decision history",
    search: "Search by title",
    status: "Status",
    allStates: "All states",
    draft: "Draft",
    pending_review: "Pending review",
    published: "Published",
    suspended: "Suspended",
    archived: "Archived",
    unknown: "Unknown state",
    moderationNote:
      "Suspension stops public discovery, acquisition and file delivery. Releasing a restriction returns the resource and its published/pending versions to draft for review. Quarantined files remain quarantined. Existing access rights and payments are preserved.",
    publisherNote:
      "Only a current moderator can release this restriction. Release returns the resource to draft; submit a clean version for review before publication.",
    confirmSuspend: "I confirm that this resource must be removed from public availability.",
    confirmRelease: "I confirm return to draft for a new review.",
    saved: "Moderation decision confirmed.",
    actionFailedDescription:
      "A failed moderation action is not a changed resource state. Reload before retrying.",
    resourceStatus: "Resource status",
    currentPassword: "Current password",
    currentPasswordHelp: "Confirm with your account password. A live session alone is not enough.",
    allowedAction: "Allowed action",
    noTransitionAllowed: "No moderation transition is allowed for the current status.",
    releaseDraftWarning:
      "Release returns a draft and requires a new review. Nothing is auto-published.",
    buildStatusLine: (version: string, status: string) =>
      `Build ${version} is currently ${status}.`,
    supportContext: "Support context",
    releaseNextAuthorStep: " Next author step: submit the draft for review.",
    open: "Open resource",
    compare: "Compare selected and latest",
    manage: "Manage versions",
    revision: "Preference revision",
    releaseNotes: "Release notes",
    publication: "Release date (UTC)",
    signIn: "Sign in",
    signInRequired: "Sign in to manage your library",
    legacySuspend: "Suspension (historical record)",
    legacyRestore: "Restore (historical record)",
    errors: {
      RESOURCE_CONTROL_INVALID: "Check the selected release and request details.",
      RESOURCE_MODERATION_INVALID: "Provide a reason, confirmation and current resource revision.",
      LIBRARY_RELEASE_CONFLICT: "Your preference changed. Reload before selecting a version.",
      LIBRARY_RELEASE_REVIEW_CHANGED:
        "The reviewed archive changed. Reload the comparison before choosing it.",
      LIBRARY_RELEASE_UNAVAILABLE: "This release is withdrawn or no longer cleared for delivery.",
      PRODUCT_METADATA_CONFLICT: "The resource changed. Reload before continuing.",
      PRODUCT_STATE_CHANGED: "This action is unavailable in the current resource state.",
      NOT_FOUND: "The resource or your current access is unavailable.",
      FORBIDDEN: "Your current permissions do not allow this action.",
      CONFLICT: "Your preference changed. Reload before selecting a version.",
      UNAUTHORIZED: "Sign in again to continue.",
      ACTOR_ID_REQUIRED: "Reload this page and confirm your account before continuing.",
      ACTOR_CHANGED: "The signed-in account changed. Reload before continuing.",
      VALIDATION_ERROR: "Check the selected release and request details.",
      RATE_LIMIT_EXCEEDED: "Too many requests. Try again shortly.",
      RATE_LIMITED: "Too many requests. Try again shortly.",
      FRESH_AUTH_REQUIRED:
        "The current password was missing or incorrect. Enter it again to repeat the decision.",
      fallback: "The result could not be confirmed. Reload the current state before retrying.",
      actionErrorDescription:
        "The result may be unknown. Retry the same request or reload the current state.",
    },
  },
  ru: {
    updates: "Версии и обновления библиотеки",
    updatesLoading: "Загрузка обновлений библиотеки…",
    versions: "Выбор версии для скачивания",
    moderation: "Модерация ресурсов",
    decisionDocumentTitle: "Решение модерации",
    moderationLoading: "Загрузка модерации ресурсов…",
    loadUnavailable: "Модерация ресурсов временно недоступна. Попробуйте ещё раз.",
    loadUnavailableHint:
      "Повтор обновляет только этот кабинет модерации. Временный сбой загрузки — не пустая очередь ревью.",
    updatesLoadUnavailable: "Обновления библиотеки временно недоступны. Попробуйте ещё раз.",
    updatesLoadUnavailableHint:
      "Повтор обновляет только эту страницу обновлений. Временный сбой загрузки — не пустой список обновлений.",
    versionsLoadUnavailable: "Выбор версии библиотеки временно недоступен. Попробуйте ещё раз.",
    versionsLoadUnavailableDescription:
      "Ошибка загрузки — это не пустой список версий. Повторите запрос, чтобы получить текущую настройку скачивания и одобренные выпуски.",
    clearFilters: "Сбросить фильтры",
    moderationHistory: "Ограничения публикации",
    all: "Все ресурсы",
    pinned: "Выбранная версия",
    unavailable: "Недоступен",
    latest: "Последняя одобренная версия",
    update_available: "Доступен другой одобренный выпуск",
    selection_unavailable: "Выбранный выпуск недоступен",
    choose: "Выбрать эту версию",
    useLatest: "Использовать последнюю одобренную",
    selected: "Выбранная версия",
    selectNote:
      "Настройка выбирает версию для скачивания. Она не подтверждает установку, не выдаёт доступ, не продлевает лицензию и не меняет привязку к серверу. При скачивании повторно проверяются доступ и результаты проверки файла.",
    latestNote:
      "Режим последней версии использует самый новый одобренный чистый выпуск. Фиксированный режим сохраняет выбранный выпуск до вашего изменения. Недоступный выпуск не заменяется автоматически.",
    selectSaved: "Версия для скачивания подтверждена.",
    saving: "Сохранение…",
    retrySame: "Повторить тот же запрос",
    reloadState: "Обновить текущее состояние",
    pendingNote:
      "Запрос отправлен. Подтвердите результат повтором того же выбора или обновите состояние перед другим выбором.",
    pendingResource: "Ресурс этого запроса",
    pendingBuild: "Запрошенная сборка",
    pendingHash: "Проверенный SHA-256",
    pendingSize: "Проверенный размер архива (байт)",
    empty: "Нет ресурсов по этому фильтру.",
    emptyHint:
      "Здесь появляются решения о приостановке и возврате в черновик, если они затронули ресурс.",
    moderationHistoryEmpty: "Ограничений публикации пока не зафиксировано.",
    emptyInventory: "В вашей библиотеке пока нет ресурсов.",
    emptyInventoryHint:
      "Полученные ресурсы появятся здесь с состоянием обновлений и выбранных версий.",
    emptyFiltered: "Нет ресурсов по этому фильтру.",
    emptyFilteredHint: "Выберите другой фильтр или покажите все ресурсы библиотеки.",
    noVersions: "Одобренных доступных версий сейчас нет.",
    noVersionsHint:
      "Пустой список версий — не ошибка загрузки. Одобренные публикации появятся здесь, когда будут доступны.",
    privateResource: "Ресурс недоступен",
    back: "Назад",
    library: "Библиотека",
    previous: "Назад",
    next: "Далее",
    page: "Страница",
    of: "из",
    reason: "Причина, видимая издателю",
    suspend: "Приостановить ресурс",
    release: "Вернуть в черновик",
    history: "История решений",
    search: "Поиск по названию",
    status: "Состояние",
    allStates: "Все состояния",
    draft: "Черновик",
    pending_review: "На проверке",
    published: "Опубликован",
    suspended: "Приостановлен",
    archived: "В архиве",
    unknown: "Неизвестное состояние",
    moderationNote:
      "Приостановка отключает публичное отображение, получение ресурса и выдачу файлов. Снятие ограничения возвращает ресурс и опубликованные/ожидающие версии в черновик для проверки. Файлы в карантине остаются в карантине. Права доступа и платежи сохраняются.",
    publisherNote:
      "Снять ограничение может только действующий модератор. После снятия ресурс возвращается в черновик: отправьте чистую версию на проверку перед публикацией.",
    confirmSuspend: "Подтверждаю, что ресурс нужно снять с публичного доступа.",
    confirmRelease: "Подтверждаю возврат в черновик для повторной проверки.",
    saved: "Решение модерации подтверждено.",
    actionFailedDescription:
      "Неуспешное действие модерации не меняет состояние ресурса. Обновите страницу перед повтором.",
    resourceStatus: "Статус ресурса",
    currentPassword: "Текущий пароль",
    currentPasswordHelp: "Подтвердите паролем аккаунта. Одной активной сессии недостаточно.",
    allowedAction: "Разрешённое действие",
    noTransitionAllowed: "Для текущего статуса нет разрешённого moderation-перехода.",
    releaseDraftWarning:
      "Снятие ограничения возвращает черновик и требует новой проверки. Автоматической публикации нет.",
    buildStatusLine: (version: string, status: string) => `Сборка ${version} сейчас ${status}.`,
    supportContext: "Контекст для поддержки",
    releaseNextAuthorStep: " Следующий шаг автора — отправка черновика на проверку.",
    open: "Открыть ресурс",
    compare: "Сравнить выбранную и последнюю",
    manage: "Управлять версиями",
    revision: "Версия настройки",
    releaseNotes: "Описание выпуска",
    publication: "Дата выпуска (UTC)",
    signIn: "Войти",
    signInRequired: "Войдите для управления библиотекой",
    legacySuspend: "Приостановка (историческая запись)",
    legacyRestore: "Восстановление (историческая запись)",
    errors: {
      RESOURCE_CONTROL_INVALID: "Проверьте выбранный выпуск и параметры запроса.",
      RESOURCE_MODERATION_INVALID: "Укажите причину, подтверждение и актуальную версию ресурса.",
      LIBRARY_RELEASE_CONFLICT: "Настройка изменилась. Обновите страницу перед выбором версии.",
      LIBRARY_RELEASE_REVIEW_CHANGED:
        "Архив изменился после сравнения. Обновите сравнение перед выбором.",
      LIBRARY_RELEASE_UNAVAILABLE: "Выпуск снят с публикации или больше не разрешён к выдаче.",
      PRODUCT_METADATA_CONFLICT: "Ресурс изменился. Обновите страницу перед продолжением.",
      PRODUCT_STATE_CHANGED: "Действие недоступно в текущем состоянии ресурса.",
      NOT_FOUND: "Ресурс или ваш действующий доступ недоступен.",
      FORBIDDEN: "Ваши действующие права не разрешают это действие.",
      CONFLICT: "Настройка изменилась. Обновите страницу перед выбором версии.",
      UNAUTHORIZED: "Войдите снова, чтобы продолжить.",
      ACTOR_ID_REQUIRED: "Обновите страницу и подтвердите аккаунт перед продолжением.",
      ACTOR_CHANGED: "Вошедший аккаунт изменился. Обновите страницу перед продолжением.",
      VALIDATION_ERROR: "Проверьте выбранный выпуск и параметры запроса.",
      RATE_LIMIT_EXCEEDED: "Слишком много запросов. Попробуйте немного позже.",
      RATE_LIMITED: "Слишком много запросов. Попробуйте немного позже.",
      FRESH_AUTH_REQUIRED:
        "Текущий пароль не указан или указан неверно. Введите его снова, чтобы повторить решение.",
      fallback: "Результат не удалось подтвердить. Обновите состояние перед повтором.",
      actionErrorDescription:
        "Результат может быть неизвестен. Повторите тот же запрос или обновите текущее состояние.",
    },
  },
} as const;
export function getResourceReleaseControlCopy(locale: Locale) {
  return locale === "ru" ? copy.ru : copy.en;
}
export function resourceStatusLabel(locale: Locale, status: string) {
  const localized = getResourceReleaseControlCopy(locale);
  const known = (["draft", "pending_review", "published", "suspended", "archived"] as const).find(
    (value) => value === status,
  );
  return known ? localized[known] : localized.unknown;
}
const buildStatusLabels = {
  en: {
    draft: "Draft",
    testing: "Testing",
    pending_review: "Pending review",
    published: "Published",
    quarantined: "Quarantined",
    retired: "Retired",
    suspended: "Suspended",
    archived: "Archived",
  },
  ru: {
    draft: "Черновик",
    testing: "Тестирование",
    pending_review: "На проверке",
    published: "Опубликована",
    quarantined: "На карантине",
    retired: "Снята",
    suspended: "Приостановлена",
    archived: "В архиве",
  },
} as const;
export function resourceBuildStatusLabel(locale: Locale, status: string) {
  const labels = locale === "ru" ? buildStatusLabels.ru : buildStatusLabels.en;
  return Object.hasOwn(labels, status)
    ? labels[status as keyof typeof labels]
    : resourceStatusLabel(locale, status);
}
export function resourceReleaseControlError(locale: Locale, code: unknown) {
  const errors = getResourceReleaseControlCopy(locale).errors;
  return typeof code === "string" && Object.hasOwn(errors, code)
    ? errors[code as keyof typeof errors]
    : errors.fallback;
}
export function resourceModerationLabel(locale: Locale, action: string) {
  const copy = getResourceReleaseControlCopy(locale);
  return action === "product.moderation_suspended"
    ? copy.suspend
    : action === "product.moderation_released"
      ? copy.release
      : action === "admin.suspend"
        ? copy.legacySuspend
        : copy.legacyRestore;
}
