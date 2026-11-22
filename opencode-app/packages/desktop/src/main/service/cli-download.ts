export * as CliDownload from "./cli-download"

import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import nodePath from "node:path"
import { inflateRawSync } from "node:zlib"
import { Effect } from "effect"

// Last resort for the CLI selection in ./cli-source: when no official build is already on the machine, fetch the
// one the official site publishes. The free tier refuses the binary this project compiles, so a shell with no
// official copy to borrow has to get one, and the vendor's own CDN is the only stable place to get it.

const ORIGIN = "https://opencode.ai"
const FEED = `${ORIGIN}/update/api/latest/desktop/opencode`
const DefaultTimeout = 10 * 60 * 1000

export interface Target {
  readonly os: "windows" | "linux" | "darwin"
  readonly arch: "x64" | "arm64"
}

export function target(platform: NodeJS.Platform = process.platform, arch: string = process.arch): Target | undefined {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : undefined
  const cpu = arch === "x64" || arch === "arm64" ? arch : undefined
  if (!os || !cpu) return undefined
  return { os, arch: cpu }
}

/** electron-builder names the per-platform feed after the target: latest.yml, latest-mac.yml, latest-linux.yml. */
export function feedName(target: Target) {
  return target.os === "darwin" ? "latest-mac.yml" : target.os === "linux" ? "latest-linux.yml" : "latest.yml"
}

/** The feed is a small YAML document; one `version:` line is all that is read, so no parser is pulled in for it. */
export function feedVersion(yaml: string) {
  const found = /^version:[ \t]*'?([0-9][0-9A-Za-z.+-]*)'?[ \t]*$/m.exec(yaml)
  return found?.[1]
}

export function assetUrl(version: string, target: Target) {
  return `${ORIGIN}/files/bin/${version}/opencode-${target.os}-${target.arch}.zip`
}

export function executableName(target: Target) {
  return target.os === "windows" ? "opencode.exe" : "opencode"
}

export class ZipError extends Error {}

/**
 * Minimal ZIP reader for a single stored or deflated entry. Kept here instead of adding a dependency: the shell
 * bundles its main process, and a native or ESM-only unzip module is a build problem for a 40-line job.
 */
export function unzipEntry(archive: Buffer, wanted: string): Buffer {
  const end = findEnd(archive)
  const entries = archive.readUInt16LE(end + 10)
  let cursor = archive.readUInt32LE(end + 16)

  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > archive.length) throw new ZipError("central directory is truncated")
    if (archive.readUInt32LE(cursor) !== 0x02014b50) throw new ZipError("bad central directory signature")

    const method = archive.readUInt16LE(cursor + 10)
    const compressed = archive.readUInt32LE(cursor + 20)
    const uncompressed = archive.readUInt32LE(cursor + 24)
    const nameLength = archive.readUInt16LE(cursor + 28)
    const extraLength = archive.readUInt16LE(cursor + 30)
    const commentLength = archive.readUInt16LE(cursor + 32)
    const localOffset = archive.readUInt32LE(cursor + 42)
    const name = archive.toString("utf8", cursor + 46, cursor + 46 + nameLength)

    if (name === wanted) {
      if (compressed === 0xffffffff || uncompressed === 0xffffffff) throw new ZipError("ZIP64 entries are not handled")
      if (localOffset + 30 > archive.length) throw new ZipError("local header is out of range")
      if (archive.readUInt32LE(localOffset) !== 0x04034b50) throw new ZipError("bad local header signature")

      const localName = archive.readUInt16LE(localOffset + 26)
      const localExtra = archive.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localName + localExtra
      if (start + compressed > archive.length) throw new ZipError("entry data is out of range")

      const raw = archive.subarray(start, start + compressed)
      const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : undefined
      if (!data) throw new ZipError(`unsupported compression method ${method}`)
      if (data.length !== uncompressed) throw new ZipError("decompressed size does not match the directory")

      return data
    }

    cursor += 46 + nameLength + extraLength + commentLength
  }

  throw new ZipError(`${wanted} is not in the archive`)
}

function findEnd(archive: Buffer) {
  const lowest = Math.max(0, archive.length - 65_557)
  for (let cursor = archive.length - 22; cursor >= lowest; cursor--) {
    if (archive.readUInt32LE(cursor) === 0x06054b50) return cursor
  }
  throw new ZipError("end of central directory not found")
}

export interface Downloaded {
  readonly version: string
  readonly binary: string
  readonly downloaded: boolean
}

/**
 * Downloads the official CLI for the version the vendor currently publishes and leaves it under `directory`.
 * Every failure removes what was written and returns undefined, so the caller keeps using the bundled build.
 */
export const ensure = Effect.fn("CliDownload.ensure")(function* (input: {
  readonly directory: string
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly timeout?: number
}) {
  const timeout = input.timeout ?? DefaultTimeout
  const platform = input.platform ?? process.platform
  const wanted = target(platform, input.arch ?? process.arch)

  if (!wanted) {
    yield* Effect.logWarning("official CLI download skipped: unsupported platform", { platform })
    return undefined as Downloaded | undefined
  }

  const yaml = yield* Effect.result(fetchText(`${FEED}/${feedName(wanted)}`, timeout))
  if (yaml._tag === "Failure") {
    yield* Effect.logWarning("official CLI feed unavailable", { reason: String(yaml.failure) })
    return undefined as Downloaded | undefined
  }

  const version = feedVersion(yaml.success)
  if (!version) {
    yield* Effect.logWarning("official CLI feed has no version")
    return undefined as Downloaded | undefined
  }

  const executable = executableName(wanted)
  const directory = nodePath.join(input.directory, version)
  const destination = nodePath.join(directory, executable)

  if (existsSync(destination)) return { version, binary: destination, downloaded: false } satisfies Downloaded

  const url = assetUrl(version, wanted)
  yield* Effect.logInfo("official CLI download started", { url, version })

  const archive = yield* Effect.result(fetchBytes(url, timeout))
  if (archive._tag === "Failure") {
    yield* Effect.logWarning("official CLI download failed", { url, reason: String(archive.failure) })
    return undefined as Downloaded | undefined
  }

  const written = yield* Effect.result(Effect.try({
    try: () => {
      const binary = unzipEntry(archive.success, executable)
      mkdirSync(directory, { recursive: true })
      const temporary = `${destination}.${process.pid}.tmp`
      writeFileSync(temporary, binary)
      if (platform !== "win32") chmodSync(temporary, 0o755)
      renameSync(temporary, destination)
      return statSync(destination).size
    },
    catch: (error) => new Error(`unpack failed: ${String(error)}`),
  }))
  if (written._tag === "Failure") {
    yield* Effect.logWarning("official CLI unpack failed", { url, reason: String(written.failure) })
    rmSync(directory, { recursive: true, force: true })
    return undefined as Downloaded | undefined
  }

  yield* Effect.logInfo("official CLI download finished", { path: destination, version, bytes: written.success })

  return { version, binary: destination, downloaded: true } satisfies Downloaded
})

const request = (url: string, timeout: number) =>
  Effect.promise(() => fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "follow" }))

const fetchText = (url: string, timeout: number) =>
  request(url, timeout).pipe(
    Effect.flatMap((response) =>
      response.ok ? Effect.promise(() => response.text()) : Effect.fail(new Error(`${url} answered HTTP ${response.status}`)),
    ),
  )

const fetchBytes = (url: string, timeout: number) =>
  request(url, timeout).pipe(
    Effect.flatMap((response) =>
      response.ok ? Effect.promise(() => response.arrayBuffer()).pipe(Effect.map((body) => Buffer.from(body))) : Effect.fail(new Error(`${url} answered HTTP ${response.status}`)),
    ),
  )
