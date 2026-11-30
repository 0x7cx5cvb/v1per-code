#!/usr/bin/env bun
import { $ } from "bun"
import { cp, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const args = new Set(process.argv.slice(2))

const fast = args.has("--fast")
const fullRelease = args.has("--release")
const profile = fast ? "dev-fast" : fullRelease ? "release" : "release-quick"
const targetSubdir = profile
const cargoArgs = ["build", "--profile", profile, "-p", "opencode-desktop"]
if (fast) {
  cargoArgs.push("--no-default-features", "--features", "knobs")
}

await $`bun run ${path.join(root, "script", "cargo.ts")} ${cargoArgs}`.cwd(root)

const metadataRaw = await $`cargo metadata --quiet --no-deps --format-version 1`.cwd(root).text()
const metadata = JSON.parse(metadataRaw) as { target_directory: string }
const binName = process.platform === "win32" ? "opencode-desktop.exe" : "opencode-desktop"
const exeSrc = path.join(metadata.target_directory, targetSubdir, binName)
if (!existsSync(exeSrc)) {
  throw new Error(`Expected built Rune binary at ${exeSrc}`)
}

const outDir = path.join(root, "dist", "rune")
await mkdir(outDir, { recursive: true })
await cp(exeSrc, path.join(outDir, binName))
console.log(`[build-rune] staged ${path.join("dist", "rune", binName)}`)

await $`bun run ${path.join(root, "script", "sync-shared-assets.ts")} --target dist/rune`.cwd(root)
