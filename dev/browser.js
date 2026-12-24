// A browser on this machine, for tests and for trying a script by hand
import { chromium } from 'playwright-core'

export const openBrowser = (options = {}) => chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : 'chromium', ...options })
