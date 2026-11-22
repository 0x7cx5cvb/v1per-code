export * as StaleProcesses from "./stale-processes"

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Effect } from "effect"

// A CLI left behind by an earlier run can hold the service port or the database and stop the shell from starting.
// Only the CLI's own names are touched, matched by their full path, so the desktop app itself is never a target —
// on Windows `OpenCode.exe` and `opencode.exe` are the same name, which is exactly why the path decides.

const run = promisify(execFile)

const CLI_NAMES = ["opencode-cli.exe", "opencode-cli", "opencode.exe", "opencode"]

/** True for a CLI binary this project could have started, wherever it lives, and false for anything else. */
export function isStaleCliPath(value: string | undefined, own: string | undefined = process.execPath) {
  if (!value) return false
  const normalized = value.replace(/\\/g, "/").toLowerCase()
  if (own && normalized === own.replace(/\\/g, "/").toLowerCase()) return false

  const name = normalized.split("/").at(-1) ?? ""
  if (!CLI_NAMES.includes(name)) return false

  // The desktop app ships `resources/opencode-cli.exe` and stages copies under `cli/` and `cli-download/`.
  return (
    normalized.includes("/resources/opencode-cli") ||
    normalized.includes("/cli/") ||
    normalized.includes("/cli-download/") ||
    normalized.includes("/.opencode/")
  )
}

/** The failures a leftover process produces: the port is taken or the database file is held open. */
export function looksLikeStaleProcess(message: string) {
  return /EADDRINUSE|address already in use|port .*in use|database is locked|SQLITE_BUSY|EBUSY|EPERM|operation not permitted/i.test(
    message,
  )
}

export interface Found {
  readonly pid: number
  readonly path: string
}

/** Every process on the machine, as pid and executable path. Missing permission for other users' processes is fine. */
export const list = (platform: NodeJS.Platform = process.platform) =>
  Effect.tryPromise({
    try: async (): Promise<Found[]> => {
      if (platform === "win32") {
        const { stdout } = await run(
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress",
          ],
          { windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 },
        )
        const parsed = JSON.parse(stdout.trim() || "[]") as unknown
        const rows = Array.isArray(parsed) ? parsed : [parsed]
        return rows.flatMap((row) => {
          const entry = row as { ProcessId?: unknown; ExecutablePath?: unknown }
          const pid = typeof entry.ProcessId === "number" ? entry.ProcessId : undefined
          const path = typeof entry.ExecutablePath === "string" ? entry.ExecutablePath : undefined
          return pid && path ? [{ pid, path }] : []
        })
      }

      const { stdout } = await run("ps", ["-eo", "pid=,args="], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })
      // On POSIX the first word of the arguments is the path the process was started from.
      return stdout
        .split("\n")
        .flatMap((line) => {
          const match = /^\s*(\d+)\s+(.+)$/.exec(line)
          if (!match) return []
          return [{ pid: Number(match[1]), path: match[2].split(" ")[0] ?? "" }]
        })
        .filter((entry) => entry.path.length > 0)
    },
    catch: (error) => new Error(`could not list processes: ${String(error)}`),
  })

export function stale(processes: readonly Found[], own: string | undefined = process.execPath) {
  return processes.filter((entry) => entry.pid !== process.pid && isStaleCliPath(entry.path, own))
}

const kill = (pid: number) =>
  Effect.tryPromise({
    try: () =>
      process.platform === "win32"
        ? run("taskkill", ["/PID", String(pid), "/F"], { windowsHide: true, timeout: 20_000 })
        : run("kill", ["-9", String(pid)], { timeout: 20_000 }),
    catch: (error) => new Error(`could not stop ${pid}: ${String(error)}`),
  })

/**
 * Kills the CLIs an earlier run left behind. Returns the pids it stopped so the log says what happened; a process
 * that refuses to die is reported and skipped instead of failing the start.
 */
export const recover = Effect.fn("StaleProcesses.recover")(function* () {
  const all = yield* list().pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* Effect.logWarning("could not look for stale CLIs", { reason: error.message })
        return undefined
      }),
    ),
  )
  if (!all) return []

  const found = stale(all)
  if (found.length === 0) return []

  yield* Effect.logWarning("stale CLIs found, stopping them", { pids: found.map((entry) => entry.pid) })

  const stopped: number[] = []
  for (const entry of found) {
    const done = yield* kill(entry.pid).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("a stale CLI would not stop", { pid: entry.pid, reason: error.message })
          return false
        }),
      ),
    )
    if (done) stopped.push(entry.pid)
  }

  // The port is released as the socket closes, not as taskkill returns.
  if (stopped.length > 0) yield* Effect.sleep("400 millis")

  return stopped
})
