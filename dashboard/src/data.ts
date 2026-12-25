// The rows src/view.js builds, field for field, and the actions src/sync.js answers.
import { collection, defineSync, flag, number, text } from "doomed";

export const data = defineSync({
  collections: {
    overview: collection("overview", {
      healthy: flag(), problems: text(), lastTick: text(), origin: text(), looking: number(), notListed: number(), sending: number(),
      watching: number(), gone: number(), unfinished: number(), modelCalls: number(), modelCost: text(), sendingOn: flag(), bumps: number(), ai: flag(),
    }),
    sites: collection("sites", {
      name: text(), version: number(), origin: text(), state: text(), reason: text(), until: text(), searchable: flag(),
      formRating: text(), goneRating: text(), stopped: flag(), checkedAt: text(),
    }),
    versions: collection("versions", { site: text(), version: number(), status: text(), origin: text(), at: text(), changes: text() }, { indexes: { bySite: ["site"] } }),
    requests: collection("requests", {
      person: text(), site: text(), siteName: text(), status: text(), proof: text(), round: number(), sentAt: text(), nextAt: text(), due: text(), updatedAt: text(),
    }, { indexes: { bySite: ["site"] } }),
    events: collection("events", { at: text(), level: text(), kind: text(), site: text(), request: text(), text: text() }, { indexes: { bySite: ["site"], byRequest: ["request"] } }),
    tasks: collection("tasks", { title: text(), question: flag(), reason: text(), site: text(), siteName: text(), request: text(), at: text(), url: text() }, { indexes: { byRequest: ["request"] } }),
    bumps: collection("bumps", {
      site: text(), siteName: text(), kind: text(), title: text(), reason: text(), state: text(), stops: flag(), times: number(), first: text(), last: text(),
      wording: text(), wordingMark: text(), pageUrl: text(), collectedAt: text(), savedPage: text(), picture: text(), summary: text(), suggestion: text(), why: text(), reading: flag(),
    }, { indexes: { bySite: ["site"] } }),
    points: collection("points", { bump: text(), point: text(), quote: text() }, { indexes: { byBump: ["bump"] } }),
    documents: collection("documents", { bump: text(), title: text(), url: text(), saved: text(), error: text() }, { indexes: { byBump: ["bump"] } }),
    notes: collection("notes", { bump: text(), who: text(), text: text(), at: text() }, { indexes: { byBump: ["bump"] } }),
    obstacles: collection("obstacles", { site: text(), title: text(), times: number(), first: text(), last: text() }, { indexes: { bySite: ["site"] } }),
    captures: collection("captures", { site: text(), request: text(), label: text(), at: text(), url: text() }, { indexes: { bySite: ["site"], byRequest: ["request"] } }),
    evidence: collection("evidence", { request: text(), round: number(), at: text(), kind: text(), listing: text(), control: text() }, { indexes: { byRequest: ["request"] } }),
  },
  mutators: {
    stopSite: { input: { id: text() }, run: (tx, { id }) => { if (tx.sites.get(id)) tx.sites.patch(id, { state: "Stopped", stopped: true, reason: "switched off by a person" }); } },
    startSite: { input: { id: text() }, run: (tx, { id }) => { if (tx.sites.get(id)) tx.sites.patch(id, { state: "Working", stopped: false, reason: "" }); } },
    decideVersion: {
      input: { site: text(), version: number(), yes: flag() },
      run: (tx, { site, version, yes }) => { if (tx.versions.get(`${site}:${version}`)) tx.versions.patch(`${site}:${version}`, { status: yes ? "trial" : "rejected" }); },
    },
    useVersion: { input: { site: text(), version: number() }, run: (tx, { site, version }) => { if (tx.versions.get(`${site}:${version}`)) tx.versions.patch(`${site}:${version}`, { status: "live" }); } },
    setSending: { input: { on: flag() }, run: (tx, { on }) => { if (tx.overview.get("now")) tx.overview.patch("now", { sendingOn: on }); } },
    collectNow: { input: {}, run: () => {} },
    decideBump: { input: { id: text(), state: text(), wording: text() }, run: (tx, { id, state }) => { if (tx.bumps.get(id)) tx.bumps.patch(id, { state }); } },
    askAbout: { input: { id: text(), question: text() }, run: () => {} },
    readAgain: { input: { id: text() }, run: () => {} },
    checkNow: { input: { id: text() }, run: () => {} },
    rehearseNow: { input: { id: text() }, run: () => {} },
  },
});
