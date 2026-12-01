"use client";
import { Button, ErrorState, Input } from "@nexus/ui";
import { Archive, LoaderCircle, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { confirmsAdminAction } from "../../moderation/admin-action-confirmation";
import {
  confirmsModerationCommand,
  moderationDetailHref,
} from "../../moderation/community-moderation-contract";
import { confirmAction } from "../../shell/confirm-action";
import { linkAccentSm, linkGhostAccentSm } from "../../shell/link-shell";
import { useNexusLocale } from "../../shell/locale";
import { skelH35W35Spin } from "../../shell/skeleton-shell";
import {
  typeBlockSpace1,
  typeFlexWrapGap2,
  typeIcon35,
  typeLabelUpperMuted,
  typeMinH11SuccessSoftEleven,
  typeSmSuccess,
  typeTenFaint,
  typeWFullMaxSmSpace2Md80,
} from "../../shell/type-shell";
import { moderationCopy, moderationError } from "../community-moderation-copy";

export function ContentModerationControls({
  contentId,
  expectedUpdatedAt,
  status,
  workspace = false,
  truncated = false,
}: {
  contentId: string;
  expectedUpdatedAt: string;
  status?: string;
  workspace?: boolean;
  truncated?: boolean;
}) {
  const router = useRouter();
  const { dictionary, locale } = useNexusLocale();
  const copy = dictionary.admin;
  const [notes, setNotes] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [pending, setPending] = useState<"publish" | "archive" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false),
    [saved, setSaved] = useState(false);
  const alive = useRef(true),
    controller = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  const requestPending = useRef(false);
  const hasNotes = notes.trim().length >= 3;

  async function moderate(action: "publish" | "archive") {
    if (
      !hasNotes ||
      currentPassword.length === 0 ||
      requestPending.current ||
      blocked ||
      (action === "publish" && (status === "published" || truncated)) ||
      (action === "archive" && status === "archived")
    )
      return;

    const general = moderationCopy(locale);
    if (
      !(await confirmAction({
        title: action === "publish" ? copy.publish : copy.archive,
        object: contentId,
        consequences:
          action === "publish" ? copy.publishContentConfirm : copy.archiveContentConfirm,
        confirmLabel: action === "publish" ? copy.publish : copy.archive,
        cancelLabel: general.back,
        closeLabel: general.back,
        ...(action === "publish" ? { danger: false } : {}),
      }))
    )
      return;

    requestPending.current = true;
    setPending(action);
    setError(null);
    const request = new AbortController();
    controller.current = request;
    try {
      const response = await fetch(
        workspace ? `/api/admin/community/${encodeURIComponent(contentId)}` : "/api/admin/actions",
        {
          method: "POST",
          cache: "no-store",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(!workspace ? { targetType: "content", targetId: contentId } : {}),
            action,
            notes: notes.trim(),
            expectedUpdatedAt,
            currentPassword,
          }),
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
        },
      );
      const data = await response.json().catch(() => null);
      if (!alive.current) return;
      if (
        !(workspace
          ? response.ok && confirmsModerationCommand(data, contentId, action, expectedUpdatedAt)
          : confirmsAdminAction(response.status, data, contentId, action))
      ) {
        const rejected = !response.ok && data?.code === "FRESH_AUTH_REQUIRED";
        // A rejected password is not an unknown outcome: keep the saved state and let the staff
        // member re-enter the password instead of forcing a reload.
        if (!rejected) setBlocked(true);
        if (workspace) setError(moderationError(locale, response.ok ? "UNCONFIRMED" : data?.code));
        else if (data?.code === "CONTENT_STATE_CHANGED")
          setError(moderationError(locale, "CONTENT_STATE_CHANGED"));
        else if (rejected) setError(moderationError(locale, "FRESH_AUTH_REQUIRED"));
        else setError(copy.contentFailed);
        return;
      }

      setNotes("");
      setBlocked(true);
      setSaved(true);
      router.refresh();
    } catch {
      if (alive.current) {
        setBlocked(true);
        setError(workspace ? moderationCopy(locale).uncertain : copy.contentUnavailable);
      }
    } finally {
      requestPending.current = false;
      if (alive.current) {
        setCurrentPassword("");
        setPending(null);
      }
    }
  }

  return (
    <div className={typeWFullMaxSmSpace2Md80} aria-busy={pending !== null ? true : undefined}>
      <label className={typeBlockSpace1}>
        <span className={typeLabelUpperMuted}>{copy.reviewNote}</span>
        <textarea
          disabled={pending !== null || blocked}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          minLength={3}
          maxLength={2000}
          rows={2}
          placeholder={copy.reviewNoteAudit}
          className="w-full resize-y rounded-md border border-base bg-inset px-2.5 py-2 text-xs text-primary transition-colors hover:border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--nexus-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--nexus-page)]"
        />
      </label>

      <Input
        id="content-moderation-password"
        name="currentPassword"
        type="password"
        label={moderationCopy(locale).currentPassword}
        hint={moderationCopy(locale).currentPasswordHelp}
        autoComplete="current-password"
        required
        minLength={1}
        maxLength={128}
        value={currentPassword}
        disabled={pending !== null || blocked}
        onChange={(event) => setCurrentPassword(event.target.value)}
      />

      <div className={typeFlexWrapGap2}>
        <Button
          type="button"
          disabled={
            !hasNotes ||
            currentPassword.length === 0 ||
            pending !== null ||
            blocked ||
            status === "published" ||
            truncated
          }
          onClick={() => void moderate("publish")}
          className={typeMinH11SuccessSoftEleven}
          variant="outline"
        >
          {pending === "publish" ? (
            <LoaderCircle className={skelH35W35Spin} aria-hidden="true" />
          ) : (
            <Send className={typeIcon35} aria-hidden="true" />
          )}
          {copy.publish}
        </Button>

        <Button
          type="button"
          disabled={
            !hasNotes ||
            currentPassword.length === 0 ||
            pending !== null ||
            blocked ||
            status === "archived"
          }
          onClick={() => void moderate("archive")}
          className="min-h-11 gap-1.5 text-[11px]"
          variant="outline"
        >
          {pending === "archive" ? (
            <LoaderCircle className={skelH35W35Spin} aria-hidden="true" />
          ) : (
            <Archive className={typeIcon35} aria-hidden="true" />
          )}
          {copy.archive}
        </Button>
      </div>

      {!hasNotes && <p className={typeTenFaint}>{copy.reviewNoteHint}</p>}
      {saved && (
        <p role="status" className={typeSmSuccess}>
          {moderationCopy(locale).saved}
        </p>
      )}
      {saved && (
        <a className={linkAccentSm} href={workspace ? moderationDetailHref(contentId) : "/admin"}>
          {moderationCopy(locale).reload}
        </a>
      )}
      {error ? (
        <ErrorState
          title={error}
          description={moderationCopy(locale).decisionFailedDescription}
          action={
            <Button
              type="button"
              disabled={pending !== null}
              onClick={() => router.refresh()}
              className={linkGhostAccentSm}
              variant="ghost"
            >
              {moderationCopy(locale).reload}
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
