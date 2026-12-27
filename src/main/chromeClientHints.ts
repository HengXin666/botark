/**
 * Desktop Chrome User-Agent / Client-Hints helpers.
 * Keeps Muse HTTPS control-plane, gateway and login windows on one clean Chrome
 * fingerprint (no Electron/BotArk identifiers, matching Sec-Ch-Ua headers).
 */
import { release as osReleaseSync } from 'node:os'

const DEFAULT_CHROME_VERSION = '136.0.0.0'

export interface GooglePlatformHint {
  header: '"Windows"' | '"macOS"' | '"Linux"'
  uaDataPlatform: 'Windows' | 'macOS' | 'Linux'
  uaOsSegment: string
  platformVersion: string
  architecture: 'x86' | 'arm'
  bitness: '32' | '64'
  oscpu: string
}

function resolvePlatformVersion(platform: NodeJS.Platform, releaseStr?: string): string {
  const effectiveRelease = releaseStr ?? (platform === process.platform ? osReleaseSync() : '')
  if (platform === 'win32') {
    const match = /^10\.0\.(\d+)/.exec(effectiveRelease)
    if (match) {
      const build = Number(match[1])
      return build >= 22000 ? '15.0.0' : '10.0.0'
    }
    return '15.0.0'
  }
  if (platform === 'darwin') {
    const match = /^(\d+)(?:\.(\d+))?/.exec(effectiveRelease)
    const major = match ? Number(match[1]) : NaN
    const minor = match?.[2] ? Number(match[2]) : 0
    if (Number.isFinite(major) && major >= 20) {
      const macMajor = major === 25 ? 26 : major >= 26 ? major : Math.max(11, major - 9)
      return `${macMajor}.${minor}.0`
    }
    return '15.0.0'
  }
  return '6.8.0'
}

export function resolvePlatformHint(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  releaseStr?: string
): GooglePlatformHint {
  const architecture: 'x86' | 'arm' = arch === 'arm64' ? 'arm' : 'x86'
  const bitness: '32' | '64' = arch === 'ia32' || arch === 'arm' ? '32' : '64'
  const platformVersion = resolvePlatformVersion(platform, releaseStr)
  if (platform === 'win32') {
    return {
      header: '"Windows"',
      uaDataPlatform: 'Windows',
      uaOsSegment: 'Windows NT 10.0; Win64; x64',
      platformVersion,
      architecture,
      bitness,
      oscpu: 'Windows NT 10.0; Win64; x64'
    }
  }
  if (platform === 'darwin') {
    return {
      header: '"macOS"',
      uaDataPlatform: 'macOS',
      uaOsSegment: 'Macintosh; Intel Mac OS X 10_15_7',
      platformVersion,
      architecture,
      bitness,
      oscpu: 'Intel Mac OS X 10.15'
    }
  }
  return {
    header: '"Linux"',
    uaDataPlatform: 'Linux',
    uaOsSegment: 'X11; Linux x86_64',
    platformVersion,
    architecture,
    bitness,
    oscpu: 'Linux x86_64'
  }
}

export function inferPlatformFromUa(
  ua: string,
  fallbackPlatform: NodeJS.Platform = process.platform
): NodeJS.Platform {
  if (/Windows NT/i.test(ua)) return 'win32'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'darwin'
  if (/Linux|X11/i.test(ua)) return 'linux'
  return fallbackPlatform
}

function normalizeChromeVersion(chromeVersion = process.versions?.chrome): string {
  return chromeVersion && /^\d+(\.\d+)*$/.test(chromeVersion) ? chromeVersion : DEFAULT_CHROME_VERSION
}

export function chromeVersionFromUserAgent(ua: string, fallback = process.versions?.chrome): string {
  const match = /\bChrome\/(\d+(?:\.\d+)*)/i.exec(ua)
  return match?.[1] ?? normalizeChromeVersion(fallback)
}

export function cleanChromeUserAgentForGoogle(
  rawUa: string,
  chromeVersion = process.versions?.chrome,
  platform: NodeJS.Platform = process.platform
): string {
  const cleaned = rawUa
    .replace(/(?:^|\s+)Electron\/[^\s]+/gi, '')
    .replace(/(?:^|\s+)(?:BotArk|BotHub)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (/Chrome\/[\d.]+/i.test(cleaned)) return cleaned
  const ver = normalizeChromeVersion(chromeVersion)
  const { uaOsSegment } = resolvePlatformHint(platform)
  return `Mozilla/5.0 (${uaOsSegment}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36`
}

export interface ChromeClientHints {
  major: string
  full: string
  secChUa: string
  secChUaFullVersion: string
  secChUaFullVersionList: string
  secChUaPlatform: '"Windows"' | '"macOS"' | '"Linux"'
  secChUaPlatformVersion: string
  secChUaArch: '"x86"' | '"arm"'
  secChUaBitness: '"32"' | '"64"'
  secChUaModel: '""'
  secChUaWow64: '?0'
  secChUaFormFactors: '"Desktop"'
  uaDataPlatform: 'Windows' | 'macOS' | 'Linux'
  platformVersion: string
  architecture: 'x86' | 'arm'
  bitness: '32' | '64'
  oscpu: string
  brands: Array<{ brand: string; version: string }>
  fullVersionList: Array<{ brand: string; version: string }>
}

export function buildChromeClientHints(
  chromeVersion = process.versions?.chrome,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): ChromeClientHints {
  const full = normalizeChromeVersion(chromeVersion)
  const major = full.split('.')[0] || '136'
  const { header, uaDataPlatform, platformVersion, architecture, bitness, oscpu } =
    resolvePlatformHint(platform, arch)
  return {
    major,
    full,
    secChUa: `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not-A.Brand";v="99"`,
    secChUaFullVersion: `"${full}"`,
    secChUaFullVersionList: `"Chromium";v="${full}", "Google Chrome";v="${full}", "Not-A.Brand";v="99.0.0.0"`,
    secChUaPlatform: header,
    secChUaPlatformVersion: `"${platformVersion}"`,
    secChUaArch: `"${architecture}"`,
    secChUaBitness: `"${bitness}"`,
    secChUaModel: '""',
    secChUaWow64: '?0',
    secChUaFormFactors: '"Desktop"',
    uaDataPlatform,
    platformVersion,
    architecture,
    bitness,
    oscpu,
    brands: [
      { brand: 'Chromium', version: major },
      { brand: 'Google Chrome', version: major },
      { brand: 'Not-A.Brand', version: '99' }
    ],
    fullVersionList: [
      { brand: 'Chromium', version: full },
      { brand: 'Google Chrome', version: full },
      { brand: 'Not-A.Brand', version: '99.0.0.0' }
    ]
  }
}
