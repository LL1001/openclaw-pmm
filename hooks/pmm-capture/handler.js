// pmm-capture/handler.js — fire-and-forget capture on reply and session boundaries
import { spawn } from "node:child_process";

const CLI = process.env.PMM_BIN || "pmm";

function eventKey(event) {
  if (event.eventKey) return event.eventKey;
  if (event.type && event.action) return `${event.type}:${event.action}`;
  return "";
}

export default function handler(event) {
  const key = eventKey(event);
  const ctx = event.context || {};
  const sessionKey = ctx.sessionKey || event.sessionKey;
  if (!sessionKey) return;

  const interesting =
    key === "message:sent" ||
    key === "command:new" ||
    key === "command:reset" ||
    key === "session:auto-reset" ||
    key === "session:compact:before" ||
    key.startsWith("session:compact");
  if (!interesting) return;

  // Failed deliveries still carry useful work; only skip explicit failures of
  // the observation event itself.
  if (key === "message:sent" && ctx.success === false) return;

  try {
    const child = spawn(CLI, ["capture", "--session", sessionKey, "--quiet", "--debounce", "20"], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, PMM_CAPTURE: "1" },
    });
    child.unref();
  } catch (err) {
    console.error("[pmm-capture] spawn failed:", err?.message || err);
  }
}
