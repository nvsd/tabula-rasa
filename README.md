# tabula-rasa

Finds a person's listings on people-search sites, sends the opt-out request, and keeps checking until the listing is proven gone.

AI writes and repairs one small script per site. Plain code runs the scripts, so the AI that repairs them never sees a customer's details.

## Try it

```sh
npm install
git clone https://github.com/builtbyfriends/doomed ../doomed && (cd ../doomed && bun install)  # Bun 1.5 or newer
npm run dashboard
npm run demo
```

The demo runs everything on your machine against pretend sites. One of them has changed its form, so you can watch it being repaired. Running as root, for example in a container, also needs `CI=1`.

`npm test` runs the tests. They need Chrome: `npx playwright-core install chromium`.

## How a request moves

1. **Find.** Search the site, by its address or through its own form. One clear match goes on, several wait for an answer on the dashboard, none means nothing is sent. Where a site cannot be searched, the request goes out anyway.
2. **Send.** Fill in the form, write down that it is about to be sent, press the button once. On sites that list records first, that is the button on this person's record. If anything dies after that, the request counts as "maybe sent" and is never pressed again.
3. **Confirm.** Open the link the site emails, when it leads to that site, or type in the code it emails. The page stays open up to 13 minutes for a code. If the code comes later, the request starts over.
4. **Recheck** after 3, 14 and 45 days, then every 90. Each check first searches for a name the site always lists. If that fails, "not found" proves nothing. Only a clean check after 45 days counts as gone.
5. **Send again** every time the listing comes back. After three rounds you get an alert, and it carries on.

At a CAPTCHA the request pauses. When someone on the team says they are ready on the dashboard, the form is filled in again and opens for them in the running browser. They do the check, and the pipeline sends the form. Nobody but the pipeline can press the button.

Where a form cannot be used, or the site keeps blocking the browser, and the site publishes an address for privacy requests, the request can go by email instead. This is off until `SEND_EMAIL` is `on`.

When it cannot finish, it stops and records why: terms, blocked browser, refused because of the state, and so on. Everything a site puts in the way is kept in a dated list, which the site's page on the dashboard links to.

The pipeline never hides that it is an automated browser.

## Collecting and bumps

A new installation only collects. Every site is searched and its form rehearsed with made-up details, and nothing is sent, until someone presses **Start sending** on the dashboard. **Only collect** goes back.

Whatever gets in the way becomes one row per site on the **Bumps** page: terms, CAPTCHAs, blocks, emailed codes, sites without a search, refusals. Each keeps the page's text and picture. Visits with made-up details never tick a box that accepts terms. Terms also keep the exact wording and a copy of every document they link to. The model sums it up, and you can ask it questions. Any quote it gives that is not in the saved text is left out. It never sees a customer's details.

Terms are accepted or refused per site, for the wording you looked at. Accepting restarts the requests that were waiting. If the wording on the form changes, those requests stop and it needs a new decision. If only a linked document changes, you get an alert and the decision stands.

## Changing the agents

`src/agents.js` lists who can do each step that plain code does not. Add yours there and set its name in `cloudflare.config.ts`.

| Setting | Does | Choices now | Sees |
| --- | --- | --- | --- |
| `REPAIR_AGENT` | Repairs and writes scripts | `claude`, `none` (match by label only) | Made-up details only |
| `CAPTCHA_AGENT` | Finishes a check meant for people | `person` | The filled-in form, so the customer's details |
| `BROWSER_AGENT` | Opens the pages, and can use a different browser per site | `cloudflare` | Everything typed into a form |

The CAPTCHA agent gets the page and has ten minutes. Its word is not enough: the page itself has to report the check as done. If it fails, the request waits for a person.

## How it repairs itself

Every site is rehearsed once a day with made-up details, up to the button. When a script fails, that site pauses for everyone and a repair starts:

1. Try again, in case it was a hiccup.
2. Try older versions.
3. Find the moved field by its label, then by asking the model.
4. Ask the model to rewrite the script.

A repair that only changes *where* a field is goes on trial once it reaches the button and a second, separate reading agrees. Three accepted requests make it live. One failure rolls it back. A rewritten script goes on trial the same way. It waits for you on the dashboard only when the second reading disagrees. New agreement wording needs a new decision on the Bumps page.

## Where things are

| Path | What it does |
| --- | --- |
| `engine/` | Site scripts, the code that runs in the page, legal deadlines, proof rules. Works without Cloudflare |
| `src/stages.js` | Each step of a request |
| `src/heal.js`, `src/scripts.js` | Repairs, trials, versions |
| `src/bumps.js` | Collecting what gets in the way, and deciding about it |
| `src/queue.js`, `src/tick.js` | The list of jobs and the schedule |
| `src/worker.js` | The Cloudflare side |
| `src/agents.js` | Agents you can swap, including the browser |
| `src/submit.js` | The only code that presses a button. Another way of removing goes here |
| `dashboard/` | The dashboard, built with Doomed |
| `migrations/` | The database |

To add a site, add its script to `engine/sites/`, list it in `engine/sites.js`, and run `node dev/try.js <site>`. It fills in the live form with made-up details and stops before the button.

When a form cannot be opened at all, give the script `closed`, with the reason, and no steps. The site is still searched, and requests go by email. When a daily rehearsal finds the form open, the repair agent writes the steps.

## Put it on Cloudflare

Needs the Workers Paid plan.

```sh
npx cf d1 create --name tabula-rasa          # put the id it prints in cloudflare.config.ts and package.json
npx cf r2 buckets create --name tabula-rasa-captures
npx cf queues create --queue-name tabula-rasa-work
npx cf ai-gateway gateways create --id tabula-rasa
dev/build-dashboard.sh
npx cf d1 migrations apply <the database id>
npx cf deploy --secrets-file secrets.json    # the first time. After that: npm run deploy
```

`secrets.json` holds the secrets, for example `{"MASTER_KEY": "...", "ADMIN_PASSWORD": "..."}`. Delete it afterwards.

- `MASTER_KEY`: from `openssl rand -base64 32`
- `ADMIN_PASSWORD`: 16 characters or more
- `ALERT_WEBHOOK`: optional, a Slack or Discord webhook

When `cf` has more than one sign-in, add `--profile <name>` to each command, or tie one to this folder with `cf auth activate <name>`.

Claude is called through Cloudflare AI Gateway and paid from the account's gateway credits, so no Anthropic key is needed. The gateway's log keeps each question and answer: page structure with made-up details, saved terms and pages, and what you ask about a bump. Without credits, repairs only match by label and bumps get no summary.

Keep a copy of `MASTER_KEY` somewhere else. Without it, nobody can read any customer's details again.

As soon as this is deployed, it starts the daily rehearsals on the real sites. It sends requests once you have added a person and pressed **Start sending**.

To send requests by email, also set up the domain in Cloudflare Email Sending and set `SEND_EMAIL` to `on`.

To receive the sites' emails, set `MAIL_DOMAIN` in `cloudflare.config.ts` and point a catch-all address for that domain at this Worker in Cloudflare Email Routing. To watch it from outside, point an uptime monitor at `/healthz`.

## Privacy

- Every person has their own key. Details, listings, emails and pictures are encrypted with it. Names are also blanked in pictures.
- Logs, events and the dashboard show people only as a short code. Details open on their own page.
- "Delete everything about this person" removes their row, key and files. Cloudflare can restore the database for up to 30 days, so allow that long before the deletion is complete.
- The dated proof names nobody, and each row carries the fingerprint of the one before, so a change shows.

## Not done yet

- Ten of the 16 real sites can be searched: Whitepages, 411, CheckPeople, Glad I Know, MyLife, FloridaParcels, PeopleFinders, USPhonebook, USA People Search and SmartBackgroundChecks. On the others a removal cannot be proven yet.
- The removal forms of the last four are behind a check that refuses Cloudflare's browser, so requests there need the email route.
- Spokeo, PropertyRecord, ThatsThem and IDCrawl refuse Cloudflare's browser. They need the email route or another browser agent.
- Whitepages shows only the first 25 people with a name in a town. When there are more, someone has to look.
- The link into the running browser and sending email have not been tried on Cloudflare.
- No request has been sent to a real site.
- Emailed codes have been tried only on a pretend site.
- The legal rules in `engine/laws/` are working notes, not checked by a lawyer.
