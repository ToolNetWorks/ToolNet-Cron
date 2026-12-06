import { ALERT_COOLDOWN_MS } from "../config";
import type { AlertDecision, AlertState } from "../types";

export interface AlertInput {
  previousState: string;
  previousDownSince: number | null;
  lastAlertAt: number | null;
  success: boolean;
  alertsEnabled: boolean;
  now: number;
}

function normalizeState(value: string): AlertState {
  return value === "up" || value === "down" ? value : "unknown";
}

/**
 * Sends one offline alert per outage and one recovery alert per recovery.
 * A cooldown coalesces rapid flapping so Telegram is never spammed.
 */
export function decideAlert(input: AlertInput): AlertDecision {
  const previous = normalizeState(input.previousState);
  const actual: AlertState = input.success ? "up" : "down";

  if (!input.alertsEnabled) {
    return {
      send: false,
      kind: null,
      nextAlertState: previous,
      nextDownSince: input.previousDownSince,
      downDurationMs: null,
    };
  }

  if (previous === actual) {
    return {
      send: false,
      kind: null,
      nextAlertState: previous,
      nextDownSince: input.previousDownSince,
      downDurationMs: null,
    };
  }

  if (previous === "unknown" && input.success) {
    return {
      send: false,
      kind: null,
      nextAlertState: "up",
      nextDownSince: null,
      downDurationMs: null,
    };
  }

  if (input.success) {
    return {
      send: true,
      kind: "recovery",
      nextAlertState: "up",
      nextDownSince: null,
      downDurationMs: Math.max(0, input.now - (input.previousDownSince ?? input.now)),
    };
  }

  // Cooldown only throttles repeated outage alerts. A single recovery message
  // always goes out so operators are not left believing the job is still down.
  const inCooldown = input.lastAlertAt !== null &&
    input.now - input.lastAlertAt < ALERT_COOLDOWN_MS;
  if (inCooldown) {
    return {
      send: false,
      kind: null,
      nextAlertState: previous,
      nextDownSince: input.previousDownSince,
      downDurationMs: null,
    };
  }

  return {
    send: true,
    kind: "offline",
    nextAlertState: "down",
    nextDownSince: input.previousDownSince ?? input.now,
    downDurationMs: null,
  };
}
