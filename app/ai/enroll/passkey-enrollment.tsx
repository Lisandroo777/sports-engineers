"use client";

import Link from "next/link";
import { useState } from "react";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";

type Enrollment = { code: string; options: PublicKeyCredentialCreationOptionsJSON };

export default function PasskeyEnrollment() {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState("");

  async function begin() {
    setBusy(true);
    setError("");
    try {
      const { beginPasskeyEnrollment } = await import("../../../lib/nba/operatorPasskeyClient");
      setEnrollment(await beginPasskeyEnrollment());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Passkey enrollment could not be started.");
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!enrollment) return;
    setBusy(true);
    setError("");
    try {
      const { finishPasskeyEnrollment } = await import("../../../lib/nba/operatorPasskeyClient");
      await finishPasskeyEnrollment(enrollment.code, enrollment.options);
      setEnrollment(null);
      setFinished(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Passkey enrollment could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#080b09] px-5 py-12 text-zinc-100">
      <div className="mx-auto max-w-xl rounded-2xl border border-white/10 bg-[#101713] p-6">
        <h1 className="text-2xl font-semibold">Set up your Preview passkey</h1>
        <p className="mt-4 text-sm leading-relaxed text-zinc-400">
          Enrollment requires separate operator approval and a passkey on this exact Preview address.
          Keep the enrollment code private. It expires after ten minutes.
        </p>
        {!finished && !enrollment && <button type="button" disabled={busy} onClick={() => void begin()}
          className="mt-6 rounded-xl bg-emerald-400 px-5 py-3 text-sm font-bold text-[#07120a] disabled:opacity-50">
          {busy ? "Starting..." : "Start enrollment"}
        </button>}
        {enrollment && <>
          <p className="mt-6 text-sm text-zinc-300">Copy this code to the trusted operator approval prompt, not to chat:</p>
          <code className="mt-3 block break-all rounded-lg bg-black/30 p-3 text-sm text-emerald-200">{enrollment.code}</code>
          <p className="mt-4 text-sm text-zinc-400">After approval, use the same browser to create your passkey.</p>
          <button type="button" disabled={busy} onClick={() => void finish()}
            className="mt-4 rounded-xl bg-emerald-400 px-5 py-3 text-sm font-bold text-[#07120a] disabled:opacity-50">
            {busy ? "Waiting for passkey..." : "Create passkey"}
          </button>
        </>}
        {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
        {finished && <p role="status" className="mt-6 text-sm text-emerald-300">Passkey enrolled. Return to DeepSide AI and sign in.</p>}
        <p className="mt-6"><Link href="/ai" className="text-sm text-emerald-300 underline">Return to DeepSide AI</Link></p>
      </div>
    </main>
  );
}
