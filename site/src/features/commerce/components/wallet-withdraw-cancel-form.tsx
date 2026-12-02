"use client";

import { Button, ErrorState, fieldControlClass } from "@nexus/ui";
import { useRouter } from "next/navigation";
import { type FormEvent, useId, useRef, useState } from "react";
import { privateApiRequest } from "../../../lib/http/private-api-request";
import { useNexusLocale } from "../../shell/locale";
import { typeBlockSmPrimary, typeMinSpace1, typeSmSuccess } from "../../shell/type-shell";
import { getWalletCopy, walletError } from "../wallet-i18n";
import { confirmedWalletWithdrawalCancel } from "../wallet-withdraw-cancel-confirmation";

export function WalletWithdrawCancelForm({
  actorId,
  intentId,
  organizationId,
}: {
  actorId: string;
  intentId: string;
  organizationId?: string;
}) {
  const { locale } = useNexusLocale();
  const copy = getWalletCopy(locale);
  const router = useRouter();
  const field = useId();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [cancelled, setCancelled] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    if (currentPassword.length === 0) {
      setError(copy.withdrawCurrentPasswordRequired);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/wallet/withdrawals/${intentId}/cancel`, {
        ...privateApiRequest({
          method: "POST",
          json: { currentPassword, ...(organizationId ? { organizationId } : {}) },
        }),
        headers: { "Content-Type": "application/json", "x-nexus-actor-id": actorId },
      });
      const body = await response.json().catch(() => null);
      const confirmed = response.ok
        ? confirmedWalletWithdrawalCancel(body, {
            intentId,
            ...(organizationId ? { organizationId } : {}),
          })
        : null;
      if (!confirmed) {
        const code = body && typeof body === "object" ? (body as { code?: unknown }).code : null;
        setError(walletError(locale, code));
        return;
      }
      setCancelled(true);
      router.refresh();
    } catch {
      setError(copy.withdrawCancelFailed);
    } finally {
      lock.current = false;
      setBusy(false);
      setCurrentPassword("");
    }
  }

  if (cancelled) {
    return (
      <p role="status" className={typeSmSuccess}>
        {copy.withdrawCancelSuccess}
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} aria-labelledby={`${field}-cancel-heading`}>
      <h4 id={`${field}-cancel-heading`} className="sr-only">
        {copy.withdrawCancel}
      </h4>
      <div className={typeMinSpace1}>
        <label htmlFor={`${field}-cancel-password`} className={typeBlockSmPrimary}>
          {copy.withdrawCurrentPassword}
        </label>
        <input
          id={`${field}-cancel-password`}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
          minLength={1}
          maxLength={128}
          disabled={busy}
          value={currentPassword}
          onChange={(event) => {
            setCurrentPassword(event.target.value);
          }}
          className={fieldControlClass({ disabled: busy, className: "min-h-11" })}
        />
      </div>
      {error ? <ErrorState title={error} description={copy.withdrawCancelFailed} /> : null}
      <Button type="submit" disabled={busy}>
        {busy ? copy.withdrawCancelling : copy.withdrawCancel}
      </Button>
    </form>
  );
}
