// What real devices report about themselves (their user agent, chip and touch points), for the parts of web/src/lib
// that decide by device. Put one in place with `put({ navigator: DEVICES.iphone })` (tests/helpers/browser.ts).
export const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  iphone26: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  firefoxIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  operaAndroid: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 OPR/86.0.0.0',
  whatsapp: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.25.78',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

/** A navigator as a device reports it. */
export const nav = (userAgent: string, chip: string, maxTouchPoints = 5, more: Record<string, unknown> = {}) => ({ userAgent, platform: chip, maxTouchPoints, ...more })

export const DEVICES = {
  iphone: nav(UA.iphone, 'iPhone'),
  /** An iPad says it is a Mac; only its touch screen tells it apart. */
  ipad: nav(UA.ipadDesktop, 'MacIntel', 5),
  mac: nav(UA.ipadDesktop, 'MacIntel', 0),
  /** Chrome on a Mac imitating an iPad: it has userAgentData, which no browser on an iPhone or iPad has. */
  macChromeAsIpad: nav(UA.ipadDesktop, 'MacIntel', 5, { userAgentData: {} }),
  android: nav(UA.android, 'Linux armv81'),
  /** Chrome's device view on a Linux computer, imitating a Pixel: the chip still names the computer. */
  devtoolsAndroid: nav(UA.android, 'Linux x86_64', 5, { userAgentData: {} }),
  windows: nav(UA.windows, 'Win32', 0, { userAgentData: {} }),
}
