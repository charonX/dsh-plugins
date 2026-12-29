import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function parseRevision(dirName: string): number {
  const match = /-(\d+)$/.exec(dirName)
  return match?.[1] ? Number.parseInt(match[1], 10) : 0
}

function collectCacheCandidates(cacheRoot: string): string[] {
  if (!existsSync(cacheRoot)) return []
  let entries: string[]
  try {
    entries = readdirSync(cacheRoot)
  } catch {
    return []
  }
  const headlessDirs = entries
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort((a, b) => parseRevision(b) - parseRevision(a))
  const fullDirs = entries
    .filter((name) => name.startsWith('chromium-'))
    .sort((a, b) => parseRevision(b) - parseRevision(a))

  const candidates: string[] = []
  for (const dir of headlessDirs) {
    const base = join(cacheRoot, dir)
    candidates.push(
      join(base, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
      join(base, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
      join(base, 'chrome-headless-shell-linux', 'chrome-headless-shell'),
      join(base, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
    )
  }
  for (const dir of fullDirs) {
    const base = join(cacheRoot, dir)
    candidates.push(
      join(base, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      join(base, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      join(base, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      join(base, 'chrome-linux', 'chrome'),
      join(base, 'chrome-win', 'chrome.exe'),
    )
  }
  return candidates
}

function isExecutableFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function findChromiumExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const envOverrides = [
    env.MEDIA_STATION_CHROMIUM_PATH,
    env.PLAYWRIGHT_EXECUTABLE_PATH,
  ].filter((v): v is string => typeof v === 'string' && v.trim() !== '')

  for (const candidate of envOverrides) {
    if (isExecutableFile(candidate.trim())) return candidate.trim()
  }

  const home = homedir()
  const cacheRoots = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    join(home, 'Library', 'Caches', 'ms-playwright'),
    join(home, '.cache', 'ms-playwright'),
  ].filter((v): v is string => typeof v === 'string' && v.trim() !== '')

  for (const root of cacheRoots) {
    for (const candidate of collectCacheCandidates(root)) {
      if (isExecutableFile(candidate)) return candidate
    }
  }

  const systemCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ]
  for (const candidate of systemCandidates) {
    if (isExecutableFile(candidate)) return candidate
  }
  return null
}
