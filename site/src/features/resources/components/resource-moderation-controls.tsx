"use client";
import {
  type ProductStatus,
  resourceModerationActionsFor,
  resourceModerationTarget,
  unavailableBuildSupportHref,
} from "@nexus/domain";
import { Button, ErrorState, Input } from "@nexus/ui";
import { resourceModerationCommandSchema } from "@nexus/validation";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { privateApiRequest } from "../../../lib/http/private-api-request";
import { confirmedResourceModeration } from "../../library/resource-release-control-confirmation";
import {
  getResourceReleaseControlCopy,
  resourceBuildStatusLabel,
  resourceReleaseControlError,
  resourceStatusLabel,
} from "../../library/resource-release-control-i18n";
import { confirmAction } from "../../shell/confirm-action";
import { useNexusLocale } from "../../shell/locale";
import { panelSpace3P5, panelSpace4P5 } from "../../shell/panel-shell";
import { surfaceInsetP3TextSmSecondary } from "../../shell/surface-shell";
import {
  typeGridGap2SmSecondarySm2,
  typeLabelBlockUpperSecondary,
  typeLabelUpperMuted,
  typeSmSecondary,
  typeSmSuccess,
} from "../../shell/type-shell";
import { stashSupportObjectContext } from "../../support/center";

const textareaClass =
  "w-full rounded-lg border border-base bg-inset px-3 py-2 text-sm text-primary transition-colors placeholder:text-[color:var(--nexus-text-faint)] hover:border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--nexus-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--nexus-page)]";
export function ResourceModerationControls({
  product,
  selectedBuild = null,
}: {
  product: { id: string; status: string; updatedAt: string };
  selectedBuild?: { id: string; status: string; version?: string } | null;
}) {
  const { locale } = useNexusLocale(),
    copy = getResourceReleaseControlCopy(locale),
    field = useId(),
    router = useRouter(),
    lock = useRef(false);
  const status = product.status as ProductStatus;
  const observedStatus = useRef(product.status);
  const observedRevision = useRef(product.updatedAt);
  const allowed = resourceModerationActionsFor(status);
  const release = allowed.includes("release");
  const action = release ? "release" : "suspend";
  const target = resourceModerationTarget(status, action);
  const [reason, setReason] = useState(""),
    [currentPassword, setCurrentPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false),
    [error, setError] = useState("");

  useEffect(() => {
    if (
      observedStatus.current !== product.status ||
      observedRevision.current !== product.updatedAt
    ) {
      observedStatus.current = product.status;
      observedRevision.current = product.updatedAt;
      setSaved(false);
      setError("");
    }
  }, [product.status, product.updatedAt]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (lock.current || saved) return;
    if (currentPassword.length === 0) return;
    if (
      observedStatus.current !== product.status ||
      observedRevision.current !== product.updatedAt
    ) {
      setError(resourceReleaseControlError(locale, "PRODUCT_STATE_CHANGED"));
      router.refresh();
      return;
    }
    if (!target || allowed.length === 0) {
      setError(resourceReleaseControlError(locale, "PRODUCT_STATE_CHANGED"));
      router.refresh();
      return;
    }
    const parsed = resourceModerationCommandSchema.safeParse({
      action,
      reason,
      expectedUpdatedAt: product.updatedAt,
    });
    if (!parsed.success) {
      setError(copy.errors.RESOURCE_MODERATION_INVALID);
      return;
    }
    if (
      !(await confirmAction({
        title: release ? copy.release : copy.suspend,
        object: product.id,
        consequences: release ? copy.confirmRelease : copy.confirmSuspend,
        confirmLabel: release ? copy.release : copy.suspend,
        cancelLabel: copy.back,
        closeLabel: copy.back,
        ...(release ? { danger: false } : {}),
      }))
    )
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/admin/resources/${encodeURIComponent(product.id)}`,
        privateApiRequest({ method: "POST", json: { ...parsed.data, currentPassword } }),
      );
      const value = await response.json().catch(() => null);
      if (!response.ok || !confirmedResourceModeration(value, product.id, parsed.data)) {
        setError(resourceReleaseControlError(locale, value?.code));
        if (response.status === 409) router.refresh();
        return;
      }
      setSaved(true);
      router.refresh();
    } catch {
      setError(copy.errors.fallback);
    } finally {
      lock.current = false;
      setBusy(false);
      setCurrentPassword("");
    }
  }

  if (allowed.length === 0) {
    return (
      <div className={panelSpace3P5}>
        <p role="note" className={typeSmSecondary}>
          {copy.moderationNote}
        </p>
        <ErrorState
          title={copy.noTransitionAllowed}
          description={copy.errors.actionErrorDescription}
        />
      </div>
    );
  }

  return (
    <form onSubmit={send} className={panelSpace4P5}>
      <p role="note" className={typeSmSecondary}>
        {copy.moderationNote}
      </p>
      <dl className={typeGridGap2SmSecondarySm2}>
        <div>
          <dt className={typeLabelUpperMuted}>{copy.resourceStatus}</dt>
          <dd className="text-primary">{resourceStatusLabel(locale, product.status)}</dd>
        </div>
        <div>
          <dt className={typeLabelUpperMuted}>{copy.allowedAction}</dt>
          <dd className="text-primary">{release ? copy.release : copy.suspend}</dd>
        </div>
      </dl>
      {release ? (
        <ErrorState
          id="resource-moderation-release-draft"
          title={copy.releaseDraftWarning}
          description={copy.errors.actionErrorDescription}
        />
      ) : null}
      {selectedBuild && selectedBuild.status !== "published" ? (
        <div className={surfaceInsetP3TextSmSecondary}>
          <p>
            {copy.buildStatusLine(
              selectedBuild.version ?? selectedBuild.id,
              resourceBuildStatusLabel(locale, selectedBuild.status),
            )}
          </p>
          <Link
            href={unavailableBuildSupportHref()}
            className="mt-2 inline-flex min-h-11 items-center text-accent underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nexus-accent)]"
            onClick={() =>
              stashSupportObjectContext({ productId: product.id, buildId: selectedBuild.id })
            }
          >
            {copy.supportContext}
          </Link>
        </div>
      ) : null}
      <fieldset disabled={busy || saved} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={`${field}-reason`} className={typeLabelBlockUpperSecondary}>
            {copy.reason}
          </label>
          <textarea
            id={`${field}-reason`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            minLength={5}
            maxLength={2000}
            rows={3}
            required
            className={textareaClass}
          />
        </div>
        <Input
          id={`${field}-password`}
          name="currentPassword"
          type="password"
          label={copy.currentPassword}
          hint={copy.currentPasswordHelp}
          autoComplete="current-password"
          required
          minLength={1}
          maxLength={128}
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
      </fieldset>
      {error ? <ErrorState title={error} description={copy.actionFailedDescription} /> : null}
      {saved ? (
        <p role="status" className={typeSmSuccess}>
          {copy.saved}
          {release ? copy.releaseNextAuthorStep : ""}
        </p>
      ) : null}
      <Button
        type="submit"
        isLoading={busy}
        disabled={saved || currentPassword.length === 0}
        className="min-h-11"
      >
        {busy ? copy.saving : release ? copy.release : copy.suspend}
      </Button>
    </form>
  );
}
