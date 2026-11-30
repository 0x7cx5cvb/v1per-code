#!/usr/bin/env bun
import { cp, mkdir, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const desktopResources = path.join(root, "packages", "desktop", "resources")
const cliDist = path.join(root, "packages", "cli", "dist")

const args = process.argv.slice(2)
const targetFlagIdx = args.indexOf("--target")
const targetDir =
  targetFlagIdx !== -1 && args[targetFlagIdx + 1]
    ? path.resolve(root, args[targetFlagIdx + 1])
    : path.join(root, "dist", "rune")

await mkdir(targetDir, { recursive: true })

async function copyIfExists(src: string, dest: string) {
  if (!existsSync(src)) return false
  await rm(dest, { recursive: true, force: true })
  await cp(src, dest, { recursive: true })
  return true
}

const cliCandidates = [
  path.join(cliDist, `opencode-${process.platform}-${process.arch}`, "bin", process.platform === "win32" ? "opencode.exe" : "opencode"),
  path.join(desktopResources, process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli"),
]

const cliDestName = process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli"
for (const src of cliCandidates) {
  if (await copyIfExists(src, path.join(targetDir, cliDestName))) {
    console.log(`[sync-shared-assets] staged ${cliDestName} from ${path.relative(root, src)}`)
    break
  }
}

for (const item of ["opencode-cli.version", "provider-profile.json", "tor", "bin"]) {
  const src = path.join(desktopResources, item)
  if (await copyIfExists(src, path.join(targetDir, item))) {
    console.log(`[sync-shared-assets] staged ${item}`)
  }
}
