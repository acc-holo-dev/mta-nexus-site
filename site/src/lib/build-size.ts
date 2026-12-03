import type { Locale } from "./i18n";
import { unknownMarker } from "./i18n/unknown";

/**
 * One rendering for a build archive size, shared by the detail card, the
 * versions history and the moderation queue: KiB below one MiB, MiB above,
 * one decimal, never `0.0`, and never two units for the same byte count.
 */
export function formatBuildSize(bytes: number, locale: Locale): string {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return unknownMarker(locale);
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
