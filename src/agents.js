// The steps where something other than plain code decides or acts. Each one is chosen by name in cloudflare.config.ts, so
// changing an agent is: write it, add it to the list here, and set its name.
import { cloudflare } from './agents/cloudflare-browser.js'
import { person } from './agents/person.js'
import { makeModel } from './model.js'

export const AGENTS = {
  // Repairs scripts. A function that takes { config, db, now, ai } and returns { findField, readFields, writeScript }, as in
  // model.js, or null for label matching only. It sees made-up details, never a customer's.
  repair: { claude: makeModel, none: () => null },

  // Finishes a check that is meant for people. { attended, work({ page, site, share, liveView, solved }) }
  //   attended  true when the request should wait until somebody says they are ready
  //   page      the Playwright page with the form filled in, so this one does see the customer's details
  //   liveView  returns a link to the running browser, or null where there is none
  //   share     shows that link to the signed-in person who said they are ready
  //   solved    waits up to the given milliseconds, and says whether the page itself reports the check as done
  // Whatever it returns is ignored: the page has to report the check as done. It cannot press the form's button.
  captcha: { person },

  // Where pages are opened. A function that takes the Worker's env and returns { open(site), liveView(page) }.
  //   open      returns a Playwright browser. It is told the site, so one agent can use different browsers for different sites
  //   liveView  returns a link to that running page, and may be left out
  // Session recording has to stay off: recordings keep everything typed into a form.
  browser: { cloudflare },
}

export function pick(kind, name) {
  if (!Object.hasOwn(AGENTS[kind], name)) throw new Error(`There is no ${kind} agent called "${name}". Choose one of: ${Object.keys(AGENTS[kind]).join(', ')}`)
  return AGENTS[kind][name]
}
