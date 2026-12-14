// electron-builder config (was the "build" key in package.json).
// BotArk ships Linux only: a single x86_64 AppImage plus latest-linux.yml
// for electron-updater. macOS and Windows targets are retired.
// Use the repository that triggered a CI release, so forks publish their own
// AppImage/update manifests instead of trying to write to the upstream repo.
const [publishOwner, publishRepo] = (
  process.env.GITHUB_REPOSITORY || 'HengXin666/botark'
).split('/')

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.qybaihe.botark',
  productName: 'BotArk',
  copyright: 'Copyright © 2026 BotArk contributors',
  directories: {
    output: 'release',
    buildResources: 'build'
  },
  files: ['out/**/*', 'package.json'],
  asar: true,
  extraResources: [
    { from: 'build/mihomo', to: 'mihomo' },
    { from: 'dist/web', to: 'web' },
    { from: 'build/icon.png', to: 'icon.png' }
  ],
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }],
    icon: 'build/icon.png',
    category: 'Utility;Development;',
    synopsis: 'All your personal AI agents in one Linux desktop workspace',
    description:
      'BotArk brings Grok Bot, ChatGPT Dot, Meta Muse, Hark, Hermes and Google Antigravity into one native desktop workspace.',
    maintainer: 'BotArk contributors',
    executableName: 'botark',
    // AppImage cannot ship a setuid chrome-sandbox. Keep Chromium's sandbox
    // enabled and rely on unprivileged user namespaces; users on kernels that
    // disable them can launch with --no-sandbox.
    executableArgs: [],
    syncDesktopName: true,
    desktop: {
      entry: {
        Name: 'BotArk',
        GenericName: 'AI Agent Workspace',
        Comment: 'All your personal AI agents in one desktop workspace',
        Categories: 'Utility;Development;',
        Keywords: 'AI;agent;chat;Grok;ChatGPT;Muse;Hark;Hermes;Antigravity;',
        StartupNotify: 'true',
        StartupWMClass: 'botark'
      }
    },
    artifactName: '${productName}-${version}-${arch}.${ext}'
  },
  appImage: {
    artifactName: '${productName}-${version}-${arch}.${ext}',
    // gzip decompresses faster than xz, so the first launch is quicker at the
    // cost of a slightly larger single-file AppImage.
    compression: 'gzip'
  },
  publish: [
    {
      provider: 'github',
      owner: publishOwner,
      repo: publishRepo,
      // release.yml creates the draft and uploads the AppImage into it,
      // then publishes once every file is there.
      releaseType: 'draft'
    }
  ]
}
