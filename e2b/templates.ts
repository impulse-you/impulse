// The two E2B templates Impulse runs on. Both derive from E2B's `desktop`
// template (Ubuntu, XFCE, Xvfb, Chrome).
//
//   impulse-browser   headed Chrome with DevTools on 9222, started at build so
//                     a new sandbox resumes with the browser already open
//   impulse-computer  the user's private computer: files, code, documents,
//                     media tools. No browser is started.
import { Template, waitForPort } from 'e2b'

export const BROWSER_TEMPLATE = 'impulse-browser'
export const COMPUTER_TEMPLATE = 'impulse-computer'
export const DEVTOOLS_PORT = 9222

export const SIZE = { cpuCount: 2, memoryMB: 4096 } as const

/** The one place the browser profile's path is set; both scripts read it. */
export const PROFILE_DIR = '/home/user/.config/impulse/chrome'

// Files are copied relative to this directory (E2B rejects absolute paths).
const CONTEXT = new URL('.', import.meta.url).pathname

export function browserTemplate() {
  return Template({ fileContextPath: CONTEXT })
    .fromTemplate('desktop')
    // Chrome ships in the desktop template's source; install only if a build
    // of it ever comes without.
    .runCmd(
      'command -v google-chrome-stable || (curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && apt-get update && apt-get install -y /tmp/chrome.deb && rm /tmp/chrome.deb)',
      { user: 'root' },
    )
    .aptInstall(['fonts-noto-cjk', 'fonts-noto-color-emoji', 'x11-utils', 'util-linux'], { noInstallRecommends: true })
    .setEnvs({ IMPULSE_PROFILE: PROFILE_DIR })
    .copy('browser-start.sh', '/usr/local/bin/impulse-browser-start', { user: 'root', mode: 0o755 })
    .copy('profile.sh', '/usr/local/bin/impulse-profile', { user: 'root', mode: 0o755 })
    .setStartCmd('/usr/local/bin/impulse-browser-start', waitForPort(DEVTOOLS_PORT))
}

export function computerTemplate() {
  return Template()
    .fromTemplate('desktop')
    .aptInstall(['ffmpeg', 'imagemagick', 'poppler-utils', 'jq', 'zip', 'unzip', 'git', 'python3-pip', 'python3-venv'], {
      noInstallRecommends: true,
    })
    // yt-dlp, for watch_video (also installed on first use if missing)
    .runCmd('python3 -m pip install --break-system-packages -U yt-dlp || true')
}
