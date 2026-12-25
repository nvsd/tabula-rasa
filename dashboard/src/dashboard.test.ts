import { test } from "doomed/test";

const site = { id: "lookup", name: "Lookup Pages", version: 1, origin: "written by hand", state: "Working", reason: "", until: "", searchable: true, formRating: "3 of 4", goneRating: "none yet", stopped: false, checkedAt: "" };
const overview = { id: "now", healthy: false, problems: "2 jobs keep failing", lastTick: "2026-12-24T02:26:00.000Z", origin: "https://app.example", looking: 1, notListed: 0, sending: 0, watching: 0, gone: 0, unfinished: 0, modelCalls: 0, modelCost: "$0.00", sendingOn: false, bumps: 1, ai: true };

test("Problems show first, a new script can be approved, and a site can be stopped", (t) => {
  const server = t.server;
  server.overview = [overview];
  server.sites = [site];
  server.versions = [{ id: "lookup:2", site: "lookup", version: 2, status: "proposed", origin: "rewritten by the model", at: "2026-12-24T02:26:00.000Z", changes: "" }];
  t.server = server;
  t.open();
  t.sees("2 jobs keep failing");
  t.press("Review Lookup Pages");
  t.press("Approve version 2");
  t.sees("Version 2: trial");
  t.press("Stop this site");
  t.sees("Stopped");
  t.equal(t.pushed, ["decideVersion", "stopSite"]);
});

test("Terms can be read, asked about and accepted, and sending is switched on by hand", (t) => {
  const server = t.server;
  server.overview = [overview];
  server.sites = [site];
  server.bumps = [{
    id: "b1", site: "lookup", siteName: "Lookup Pages", kind: "terms", title: "Terms to accept", reason: "The form has a box that accepts terms", state: "new", stops: true, times: 1, first: "2026-12-24", last: "2026-12-24",
    wording: "I agree to the terms", wordingMark: "abc", pageUrl: "https://lookup.example/optout", collectedAt: "2026-12-24", savedPage: "https://app.example/saved/1/page", picture: "", summary: "They want disputes settled by an arbitrator", suggestion: "Refuse, and write instead", why: "", reading: false,
  }];
  server.points = [{ id: "b1:000", bump: "b1", point: "No going to court", quote: "binding arbitration" }];
  server.documents = [{ id: "b1:0", bump: "b1", title: "Terms of service", url: "https://lookup.example/terms", saved: "https://app.example/saved/1/0", error: "" }];
  t.server = server;
  t.open();
  t.sees("Collecting only");
  t.press("Look at 1 bump");
  t.press("Lookup Pages: Terms to accept");
  t.sees("“binding arbitration”");
  t.type("Question", "Can they sue our customer?");
  t.press("Ask");
  t.press("Accept these terms");
  t.sees("Accepted");
  t.press("Overview");
  t.press("Start sending");
  t.sees("Sending requests");
  t.equal(t.pushed, ["askAbout", "decideBump", "setSending"]);
});
