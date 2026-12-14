/**
 * Session timers — a `timer` tool that schedules a wake inside the running
 * session.
 *
 * This is deliberately the smallest thing that answers "come back to this in a
 * while". A timer lives in a Map in this process, is armed with setTimeout, and
 * is gone when the process is gone: closing the session or restarting Pi cancels
 * everything, silently and completely. There is no state file, no daemon, and
 * nothing shared with any other session, so nothing accumulates and no timer can
 * bring a session back from the dead.
 *
 * The trade is stated once so it does not need rediscovering: a timer cannot
 * outlive the session that set it. A watch that has to survive a closed session
 * needs a process that outlives it, which is a different design with different
 * costs.
 *
 * The timers Map is created inside the extension factory, not at module scope,
 * because one process can host several sessions (pi-web does); module state
 * would leak one session's timers into another's listing.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** setTimeout overflows above this and fires immediately. */
const MAX_DELAY_MS = 2 ** 31 - 1;

const DURATION_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

interface Timer {
  id: string;
  name: string;
  /** When the timer was requested, for reporting the interval actually set. */
  setAt: number;
  dueAt: number;
  handle: NodeJS.Timeout;
}

/**
 * Parse `90s`, `10m`, `1h30m`, `500ms` into milliseconds. The whole string must
 * be consumed, so a typo fails instead of scheduling something unintended.
 */
function parseAfter(text: string): number | undefined {
  const compact = text.replace(/\s+/g, "");
  if (!compact) return undefined;
  let total = 0;
  let consumed = 0;
  for (const match of compact.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) {
    total += Number(match[1]) * DURATION_MS[match[2]];
    consumed += match[0].length;
  }
  if (consumed !== compact.length || total <= 0) return undefined;
  return total;
}

/** `1h30m`, `45s` — for reporting what was set. */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.round(ms / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds) parts.push(`${seconds}s`);
  return parts.join("");
}

function formatClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour12: false });
}

export default function (pi: ExtensionAPI) {
  const timers = new Map<string, Timer>();

  /**
   * Arm one timer. Long intervals are re-armed in slices because setTimeout
   * cannot express more than about 24.8 days.
   */
  function arm(timer: Timer): void {
    const remaining = Math.max(timer.dueAt - Date.now(), 0);
    timer.handle = setTimeout(() => {
      if (Date.now() < timer.dueAt) {
        arm(timer);
        return;
      }
      timers.delete(timer.id);
      pi.sendMessage(
        {
          customType: "timer",
          display: true,
          content: `Timer fired: "${timer.name}" (${timer.id}), set for ${formatDuration(timer.dueAt - timer.setAt)}.`,
        },
        // followUp delivers at the end of the current run; triggerTurn is what
        // makes an idle session come back to life.
        { deliverAs: "followUp", triggerTurn: true },
      );
    }, Math.min(remaining, MAX_DELAY_MS));
    // A pending timer must not be the reason a `pi -p` run refuses to exit.
    timer.handle.unref?.();
  }

  pi.registerTool({
    name: "timer",
    label: "timer",
    description:
      "Schedule a wake inside this session. The timer is in-process: it survives until it fires or the session ends, whichever comes first, and it is not persisted, shared or visible to any other session. Actions: set (needs after or at), list, cancel (needs id).",
    promptSnippet: "Set, list and cancel timers that wake this session",
    promptGuidelines: [
      "A timer exists only while this session is open. Do not use one to schedule work meant to survive a restart.",
      "Prefer the bash tool over a timer for waiting on a command: bash backgrounds slow commands and wakes you itself, with no timer to set or forget.",
    ],
    parameters: Type.Object({
      action: Type.Union([Type.Literal("set"), Type.Literal("list"), Type.Literal("cancel")], {
        description: "set a timer, list pending timers, or cancel one",
      }),
      after: Type.Optional(
        Type.String({ description: "Delay from now: 90s, 10m, 1h30m. Needs action: set." }),
      ),
      at: Type.Optional(
        Type.String({
          description:
            "Absolute time as ISO-8601 with an explicit offset or Z, e.g. 2026-12-13T18:00:00-08:00. Needs action: set.",
        }),
      ),
      name: Type.Optional(
        Type.String({ description: "Short label for what to come back to; shown when it fires." }),
      ),
      id: Type.Optional(Type.String({ description: "Timer id, from list. Needs action: cancel." })),
    }),

    async execute(_toolCallId, params) {
      const action = params.action;

      if (action === "list") {
        if (timers.size === 0) {
          return { content: [{ type: "text" as const, text: "No timers pending." }] };
        }
        const now = Date.now();
        const lines = [...timers.values()]
          .sort((a, b) => a.dueAt - b.dueAt)
          .map(
            (timer) =>
              `${timer.id}  ${formatDuration(timer.dueAt - now)} left  at ${formatClock(timer.dueAt)}  "${timer.name}"`,
          );
        return { content: [{ type: "text" as const, text: lines.join("\n") }] };
      }

      if (action === "cancel") {
        const id = params.id?.trim();
        if (!id) {
          const pending = timers.size ? ` Pending: ${[...timers.keys()].join(", ")}.` : "";
          return {
            content: [{ type: "text" as const, text: `cancel needs an id.${pending}` }],
            isError: true,
          };
        }
        const timer = timers.get(id);
        if (!timer) {
          return { content: [{ type: "text" as const, text: `No timer ${id}.` }], isError: true };
        }
        clearTimeout(timer.handle);
        timers.delete(id);
        return { content: [{ type: "text" as const, text: `Cancelled ${id} ("${timer.name}").` }] };
      }

      let delayMs: number | undefined;
      if (params.after) {
        delayMs = parseAfter(params.after);
        if (delayMs === undefined) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Cannot read "${params.after}" as a duration. Use forms like 90s, 10m, 1h30m.`,
              },
            ],
            isError: true,
          };
        }
      } else if (params.at) {
        const due = Date.parse(params.at);
        if (Number.isNaN(due)) {
          return {
            content: [{ type: "text" as const, text: `Cannot parse "${params.at}" as a time.` }],
            isError: true,
          };
        }
        // An ISO string without an offset is parsed in the local zone, which is
        // a different instant than the reader assumes; refuse rather than guess.
        if (!/(Z|[+-]\d{2}:?\d{2})$/.test(params.at.trim())) {
          return {
            content: [
              {
                type: "text" as const,
                text: `"${params.at}" has no timezone. Include an offset or Z, e.g. 2026-12-13T18:00:00-08:00.`,
              },
            ],
            isError: true,
          };
        }
        delayMs = due - Date.now();
        if (delayMs <= 0) {
          return {
            content: [{ type: "text" as const, text: `${params.at} is in the past.` }],
            isError: true,
          };
        }
      } else {
        return {
          content: [{ type: "text" as const, text: "set needs either after or at." }],
          isError: true,
        };
      }

      const id = `t-${Math.random().toString(36).slice(2, 7)}`;
      const timer: Timer = {
        id,
        name: params.name?.trim() || "timer",
        setAt: Date.now(),
        dueAt: Date.now() + delayMs,
        handle: undefined as unknown as NodeJS.Timeout,
      };
      timers.set(id, timer);
      arm(timer);

      return {
        content: [
          {
            type: "text" as const,
            text: `Timer ${id} set for ${formatDuration(delayMs)} (fires at ${formatClock(timer.dueAt)}): "${timer.name}".`,
          },
        ],
      };
    },
  });
}
