"use client";

import { Button, ErrorState, Input } from "@nexus/ui";
import { BadgeCheck, LoaderCircle, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { PlatformRequestError, platformRequest } from "../../community/user-platform-client";
import { getUserPlatformCopy } from "../../community/user-platform-copy";
import { confirmAction } from "../../shell/confirm-action";
import { linkGhostAccentSm } from "../../shell/link-shell";
import { useNexusLocale } from "../../shell/locale";
import { skelH35W35Spin } from "../../shell/skeleton-shell";
import {
  typeBlockSpace1,
  typeFlexWrapGap2,
  typeIcon35,
  typeLabelUpperMuted,
  typeTenFaint,
  typeWFullMaxSmSpace2Md80,
} from "../../shell/type-shell";
import {
  verificationCopy,
  verificationDecisionError,
} from "../../trust/verification-workspace-copy";
import {
  buildVerificationDecisionPayload,
  normalizeVerificationReviewNotes,
} from "../verification-moderation";

export function VerificationModerationControls({
  requestId,
  applicationRevision,
}: {
  requestId: string;
  applicationRevision?: string;
}) {
  const router = useRouter();
  const { dictionary, locale } = useNexusLocale();
  const copy = dictionary.admin;
  function safeMessage(failure: unknown, fallback: string) {
    const text = failure instanceof Error ? failure.message : "";
    const labels = verificationCopy(locale);
    return [
      ...Object.values(copy),
      ...Object.values(labels),
      ...Object.values(getUserPlatformCopy(locale)),
    ].includes(text)
      ? text
      : fallback;
  }
  const [notes, setNotes] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [pending, setPending] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const guard = useRef(false),
    alive = useRef(true),
    controller = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);

  const normalizedNotes = normalizeVerificationReviewNotes(notes);
  const hasNotes = normalizedNotes !== null;

  async function decide(action: "approve" | "reject") {
    const payload = buildVerificationDecisionPayload(requestId, action, notes);
    if (!payload || currentPassword.length === 0 || guard.current || blocked) return;

    const labels = verificationCopy(locale);
    if (
      !(await confirmAction({
        title: action === "approve" ? copy.approve : copy.reject,
        object: requestId,
        consequences:
          action === "approve" ? copy.approveVerificationConfirm : copy.rejectVerificationConfirm,
        confirmLabel: action === "approve" ? copy.approve : copy.reject,
        cancelLabel: labels.cancel,
        closeLabel: labels.cancel,
        ...(action === "approve" ? { danger: false } : {}),
      }))
    )
      return;

    guard.current = true;
    controller.current = new AbortController();
    setPending(action);
    setError(null);
    try {
      const decision = action === "approve" ? "approved" : "rejected";
      const data = await platformRequest(
        `/api/admin/verification/${encodeURIComponent(requestId)}`,
        locale,
        "PATCH",
        {
          decision,
          reviewNotes: payload.notes,
          ...(applicationRevision ? { expectedApplicationRevision: applicationRevision } : {}),
          currentPassword,
        },
        controller.current.signal,
        verificationDecisionError,
      );
      if (!alive.current) return;
      if (
        !z.object({ id: z.literal(requestId), status: z.literal(decision) }).safeParse(data).success
      )
        throw new Error(verificationCopy(locale).decisionUnavailable);
      setNotes("");
      router.refresh();
    } catch (caught) {
      if (!alive.current) return;
      // A rejected password is a known outcome: allow re-entry instead of forcing a reload.
      if (!(caught instanceof PlatformRequestError && caught.code === "FRESH_AUTH_REQUIRED"))
        setBlocked(true);
      setError(safeMessage(caught, verificationCopy(locale).decisionUnavailable));
    } finally {
      guard.current = false;
      if (alive.current) {
        setCurrentPassword("");
        setPending(null);
      }
    }
  }

  return (
    <div className={typeWFullMaxSmSpace2Md80} aria-busy={pending !== null}>
      <label className={typeBlockSpace1}>
        <span className={typeLabelUpperMuted}>{copy.reviewNote}</span>
        <textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          minLength={3}
          maxLength={2000}
          disabled={pending !== null || blocked}
          rows={2}
          placeholder={copy.reviewNoteDecision}
          className="w-full resize-y rounded-md border border-base bg-inset px-2.5 py-2 text-xs text-primary transition-colors hover:border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--nexus-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--nexus-page)]"
        />
      </label>

      <Input
        id="verification-moderation-password"
        name="currentPassword"
        type="password"
        label={verificationCopy(locale).currentPassword}
        hint={verificationCopy(locale).currentPasswordHelp}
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
          disabled={!hasNotes || currentPassword.length === 0 || pending !== null || blocked}
          onClick={() => void decide("approve")}
          className="min-h-11 gap-1.5 border-[color:var(--nexus-success)]/25 bg-success-soft text-[11px] text-success"
          variant="outline"
        >
          {pending === "approve" ? (
            <LoaderCircle className={skelH35W35Spin} aria-hidden="true" />
          ) : (
            <BadgeCheck className={typeIcon35} aria-hidden="true" />
          )}
          {copy.approve}
        </Button>

        <Button
          type="button"
          disabled={!hasNotes || currentPassword.length === 0 || pending !== null || blocked}
          onClick={() => void decide("reject")}
          className="min-h-11 gap-1.5 border-[color:var(--nexus-danger)]/25 bg-danger-soft text-[11px] text-danger"
          variant="outline"
        >
          {pending === "reject" ? (
            <LoaderCircle className={skelH35W35Spin} aria-hidden="true" />
          ) : (
            <XCircle className={typeIcon35} aria-hidden="true" />
          )}
          {copy.reject}
        </Button>
      </div>

      {!hasNotes && <p className={typeTenFaint}>{copy.reviewNoteHint}</p>}
      {error ? (
        <ErrorState
          title={error}
          description={verificationCopy(locale).decisionFailedDescription}
          action={
            blocked && pending === null ? (
              <Button
                type="button"
                onClick={() => router.refresh()}
                className={linkGhostAccentSm}
                variant="ghost"
              >
                {verificationCopy(locale).reload}
              </Button>
            ) : null
          }
        />
      ) : blocked && pending === null ? (
        <Button
          type="button"
          onClick={() => router.refresh()}
          className={linkGhostAccentSm}
          variant="ghost"
        >
          {verificationCopy(locale).reload}
        </Button>
      ) : null}
    </div>
  );
}
