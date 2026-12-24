import { test } from "doomed/test";

const site = { id: "lookup", name: "Lookup Pages", version: 1, origin: "written by hand", state: "Working", reason: "", until: "", searchable: true, formRating: "3 of 4", goneRating: "none yet", stopped: false, checkedAt: "" };
const overview = { id: "now", healthy: false, problems: "2 jobs failed for good in the last day", lastTick: "2026-12-24T02:26:00.000Z", origin: "https://app.example", looking: 1, notListed: 0, sending: 0, watching: 0, gone: 0, unfinished: 0, modelCalls: 0, modelCost: "$0.00" };

test("Problems show first, a new script can be approved, and a site can be stopped", (t) => {
  const server = t.server;
  server.overview = [overview];
  server.sites = [site];
  server.versions = [{ id: "lookup:2", site: "lookup", version: 2, status: "proposed", origin: "rewritten by the model", at: "2026-12-24T02:26:00.000Z", changes: "" }];
  t.server = server;
  t.open();
  t.sees("2 jobs failed for good in the last day");
  t.press("Review Lookup Pages");
  t.press("Approve version 2");
  t.sees("Version 2: trial");
  t.press("Stop this site");
  t.sees("Stopped");
  t.equal(t.pushed, ["decideVersion", "stopSite"]);
});
