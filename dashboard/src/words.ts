const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 2026-12-24T02:26:34.000Z as "Dec 24, 02:26 UTC", or "Dec 24" for a plain day. */
export function when(iso: string): string {
  if (!iso) return "";
  const day = `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
  return iso.length > 10 ? `${day}, ${iso.slice(11, 16)} UTC` : day;
}

const EVIDENCE: Record<string, string> = {
  started: "Request started", submitted: "Sent, confirmed by the site", maybe_submitted: "Sent, not confirmed by the site",
  sent_by_person: "Finished another way", emailed: "Emailed to the site", refused_state: "Refused because of the state",
};
export function proofLine(e: { kind: string; listing: string }): string {
  if (e.kind !== "check") return EVIDENCE[e.kind] ?? e.kind;
  return { found: "Searched again: listing still there", not_found: "Searched again: listing gone", error: "Searched again: the search itself was broken" }[e.listing] ?? "Searched again";
}

type Tone = "accent" | "info" | "warning" | "danger" | "success";
export function siteTone(state: string): Tone {
  return ({ Working: "success", "On trial": "info", Repairing: "warning", "On hold": "warning", Stopped: "danger" } as Record<string, Tone>)[state] ?? "info";
}
export const bumpTone = (state: string): Tone => (({ new: "warning", accepted: "success", refused: "danger" } as Record<string, Tone>)[state] ?? "info");
export function proofTone(proof: string): Tone {
  if (proof === "Proven gone") return "success";
  if (/^Stopped|^Refused|^Still public|^Came back/.test(proof)) return "danger";
  if (/late|Cannot/.test(proof)) return "warning";
  return "info";
}
