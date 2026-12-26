// The watchdog of `spawnBounded` (child-bound.mjs):
//   node <this> <caller pid> <bound ms> moved <command> [args...]
// spawnSync blocks its caller, so the caller cannot answer a signal while it
// waits. spawnSync starts this process in the caller's process group; this
// process starts the command detached (a process group of its own). The
// signals of the caller's job that it handles are the one table of
// child-bound-signals.mjs: it SIGKILLs that whole group at an "end" signal
// (SIGTERM, which spawnSync sends at the bound, and SIGHUP), and passes a
// "pass" signal on to the group as it is (SIGINT, SIGQUIT, SIGUSR2: after it,
// a caller that is gone ends nothing, and the command has the bound plus 1 s
// to end). It SIGKILLs the group too when the caller is gone: its parent is
// not the caller pid it was given, checked before the command starts, every
// 100 ms after, and at the command's exit, then every 5 ms for up to 250 ms
// if a worker remains in the detached group. A Ctrl-Z of the caller's job is
// passed on as SIGTSTP, then SIGSTOP of the group and of this process 500 ms
// later; a SIGCONT is passed on too.
// A stdout or stderr that is a pipe is relayed through this process, so it
// leaves when the command has exited and those pipes are closed, as spawnSync
// waits: a descendant that holds them keeps it here, guarding the group, and
// one that holds none of them costs at most the extra 250 ms. When the
// caller's end is closed, the relay closes the command's end, as the caller's
// exit would. Any other stdio is passed on as it is. Fd 3 gets one JSON note:
// the command's pid, or why it did not start. When a stdio of this process is
// a terminal, the command stays in this process group instead, so a terminal
// read or mode change does not stop it as a background job, the terminal's
// signals reach it directly, and only the command's own pid is killed.
// "moved": the NODE_* variables of the command's env (given or inherited)
// reach the command, not this process: spawnBounded moved them into
// NODE_CHILD_BOUND_ENV, a JSON object of NODE_* names and string values. Any
// other mode, or a moved env that is not such an object, is refused.
import { spawn } from "node:child_process";
import { fstatSync, writeSync } from "node:fs";
import { isatty } from "node:tty";
import { WATCHDOG_SIGNALS } from "./child-bound-signals.mjs";

const [callerArg, boundArg, envArg, command, ...args] = process.argv.slice(2);
const caller = Number(callerArg);
const bound = Number(boundArg);
const onTerminal = [0, 1, 2].some((fd) => isatty(fd));
let group = 0;
let interrupted = false;
let stopping = null;

const toGroup = (signal) => {
  try {
    if (group > 1) process.kill(onTerminal ? group : -group, signal);
  } catch {
    // ESRCH: no member of the group is left.
  }
};
const killGroup = () => toGroup("SIGKILL");
const note = (value) => {
  try {
    writeSync(3, JSON.stringify(value));
  } catch {
    // No fd 3: nobody reads the note.
  }
};
const refuse = (code) => (note({ error: { code } }), process.exit(1));
const leaveBy = (signal) => {
  process.removeAllListeners(signal);
  process.exitCode = 1;
  process.kill(process.pid, signal);
};
const endAll = () => (killGroup(), leaveBy("SIGKILL"));
const callerGone = () => process.ppid !== caller;

// On a terminal the command is in this group and gets the job's "pass"
// signals itself; this process only stops treating a gone caller as the end.
// A kind other than "pass" ends the group.
const passOn = (signal) => () => ((interrupted = true), onTerminal || toGroup(signal));
for (const [signal, kind] of Object.entries(WATCHDOG_SIGNALS)) process.on(signal, kind === "pass" ? passOn(signal) : endAll);
if (!onTerminal) {
  process.on("SIGTSTP", () => {
    toGroup("SIGTSTP");
    clearTimeout(stopping);
    stopping = setTimeout(() => (toGroup("SIGSTOP"), process.kill(process.pid, "SIGSTOP")), 500);
  });
  process.on("SIGCONT", () => (clearTimeout(stopping), toGroup("SIGCONT")));
}
const { NODE_CHILD_BOUND_ENV: movedText, ...ownEnv } = process.env;
let moved = null;
try {
  moved = JSON.parse(movedText ?? "");
} catch {
  // Not JSON: refused below.
}
const movedOk =
  moved !== null && typeof moved === "object" && !Array.isArray(moved) && Object.entries(moved).every(([k, v]) => k.startsWith("NODE_") && typeof v === "string");
if (!(Number.isInteger(caller) && caller > 1 && Number.isInteger(bound) && bound >= 1 && envArg === "moved" && movedOk)) refuse("EWATCHDOGARGS");
if (callerGone()) refuse("ECALLERGONE");
const deadline = performance.now() + bound + 1000;
// A gone caller ends the group one turn later, so that a SIGINT which ended
// the caller (a Ctrl-C) is read first.
const callerWatch = setInterval(() => {
  if (performance.now() >= deadline) endAll();
  else if (!interrupted && callerGone()) setImmediate(() => interrupted || endAll());
}, 100);

const piped = (fd) => {
  try {
    const s = fstatSync(fd);
    return s.isFIFO() || s.isSocket();
  } catch {
    return false;
  }
};
const relayed = [1, 2].filter(piped);
const env = { ...ownEnv, ...moved };
const child = spawn(command, args, {
  stdio: [0, relayed.includes(1) ? "pipe" : 1, relayed.includes(2) ? "pipe" : 2, "ignore"],
  detached: !onTerminal,
  env,
});
group = child.pid ?? 0;
if (group) note({ pid: group });
let open = relayed.length;
let exit = null;
// After SIGKILL the caller can still be our parent. On Linux the change took
// 2.8 ms median, 10 ms max for a small caller (19 ms max on 2 CPUs shared
// with 2 busy loops), 27 ms max at 300 MB, 61 ms median and 96 ms max at 1000 MB.
const CALLER_GRACE_MS = 250;
const groupHasMembers = () => {
  try {
    process.kill(-group, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
};
const finish = () => {
  if (exit.signal) leaveBy(exit.signal);
  else process.exit(exit.code ?? 1);
};
let leaving = false;
const leave = () => {
  if (leaving || exit === null || open > 0) return;
  leaving = true;
  clearInterval(callerWatch);
  if (onTerminal) return finish();
  if (callerGone()) {
    killGroup();
    return finish();
  }
  if (!groupHasMembers()) return finish();
  // The caller is blocked in spawnSync waiting for us. If it goes away
  // while we re-read its pid, it was ended while it waited.
  const until = performance.now() + CALLER_GRACE_MS;
  const check = () => {
    const remaining = until - performance.now();
    if (callerGone()) killGroup();
    else if (remaining > 0) return setTimeout(check, Math.min(5, remaining));
    finish();
  };
  setTimeout(check, 5);
};
for (const fd of relayed) {
  const from = child.stdio[fd];
  from.on("data", (chunk) => {
    try {
      for (let at = 0; at < chunk.length; ) {
        try {
          at += writeSync(fd, chunk, at);
        } catch (err) {
          if (err?.code !== "EAGAIN") throw err;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
      }
    } catch {
      from.destroy(); // the caller's end is closed
    }
  });
  from.on("close", () => ((open -= 1), leave()));
}
child.on("error", ({ code, errno, path }) => (note({ error: { code, errno, path } }), process.exit(127)));
child.on("exit", (code, signal) => group && ((exit = { code, signal }), leave()));
