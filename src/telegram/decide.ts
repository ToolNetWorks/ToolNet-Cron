import { ALERT_COOLDOWN_MS } from "../config";
import type { AlertDecision, AlertKind, AlertState, ErrorKind } from "../types";

export interface AlertInput {
  previousState: string;
  previousDownSince: number | null;
  lastAlertAt: number | null;
  lastRepeatAlertAt: number | null;
  failureCount: number;
  success: boolean;
  errorKind: ErrorKind;
  responseMs: number;
  alertsEnabled: boolean;
  notifyOffline: boolean;
  notifyRecovery: boolean;
  notifyAuth: boolean;
  notifyTimeout: boolean;
  notifySlow: boolean;
  slowThresholdMs: number;
  failureThreshold: number;
  repeatAlertMinutes: number;
  now: number;
}

function normalizeState(value: string): AlertState {
  return value === "up" || value === "down" ? value : "unknown";
}

function decision(
  send: boolean,
  kind: AlertKind | null,
  nextAlertState: AlertState,
  nextDownSince: number | null,
  downDurationMs: number | null = null,
  repeat = false,
): AlertDecision {
  return { send, kind, nextAlertState, nextDownSince, downDurationMs, repeat };
}

function inCooldown(lastAlertAt: number | null, now: number): boolean {
  return lastAlertAt !== null && now - lastAlertAt < ALERT_COOLDOWN_MS;
}

/**
 * Chooses at most one Telegram alert per run. Failure thresholds, per-job
 * notification switches, cooldowns and repeat intervals prevent spam.
 */
export function decideAlert(input: AlertInput): AlertDecision {
  const previous = normalizeState(input.previousState);
  if (!input.alertsEnabled) {
    return decision(false, null, previous, input.previousDownSince);
  }

  const notifyRecovery = input.notifyRecovery ?? true;
  const notifyAuth = input.notifyAuth ?? true;
  const notifyTimeout = input.notifyTimeout ?? true;
  const notifyOffline = input.notifyOffline ?? true;
  const notifySlow = input.notifySlow ?? false;
  const failureThreshold = input.failureThreshold ?? 1;
  const repeatAlertMinutes = input.repeatAlertMinutes ?? 0;
  const slowThresholdMs = input.slowThresholdMs ?? 0;
  const errorKind = input.errorKind ?? "http";

  if (input.success) {
    const slow = notifySlow &&
      slowThresholdMs > 0 &&
      input.responseMs >= slowThresholdMs;
    if (previous === "down") {
      if (!notifyRecovery) {
        return decision(false, null, "up", null);
      }
      return decision(
        true,
        "recovery",
        "up",
        null,
        Math.max(0, input.now - (input.previousDownSince ?? input.now)),
      );
    }
    if (slow && !inCooldown(input.lastAlertAt, input.now)) {
      return decision(true, "slow", "up", null);
    }
    return decision(false, null, "up", null);
  }

  const nextFailureCount = (input.failureCount ?? 0) + 1;
  const thresholdReached = nextFailureCount >= failureThreshold;
  const canSend = !inCooldown(input.lastAlertAt, input.now);
  const startDown = input.previousDownSince ?? input.now;

  if (canSend && errorKind === "auth" && notifyAuth) {
    return decision(true, "auth", "down", startDown);
  }
  if (canSend && errorKind === "timeout" && notifyTimeout) {
    return decision(true, "timeout", "down", startDown);
  }
  if (canSend && thresholdReached && notifyOffline) {
    return decision(true, "offline", "down", startDown);
  }

  if (previous === "down" && repeatAlertMinutes > 0) {
    const lastRepeat = input.lastRepeatAlertAt ?? input.lastAlertAt;
    const repeatDue = lastRepeat === null ||
      input.now - lastRepeat >= repeatAlertMinutes * 60_000;
    if (repeatDue && canSend) {
      return decision(true, "repeat", "down", startDown, null, true);
    }
  }

  if (previous === "down") {
    return decision(false, null, "down", startDown);
  }
  // Keep the previous state until the threshold is reached so the first
  // qualifying failure can still produce an offline alert.
  return decision(false, null, previous, input.previousDownSince);
}
