import { Badge, FieldRow, Input, Link, Press, Section, Stack, Surface, Text } from "doomed";
import { bumpTone, when } from "./words";

const STATE: Record<string, string> = { new: "To look at", accepted: "Accepted", refused: "Refused", done: "Dealt with" };

export type Bump = {
  id: string; site: string; siteName: string; kind: string; title: string; reason: string; state: string; stops: boolean; times: number; first: string; last: string;
  wording: string; wordingMark: string; pageUrl: string; collectedAt: string; savedPage: string; picture: string; summary: string; suggestion: string; why: string; reading: boolean;
};

export function BumpList({ label, bumps, open }: { label: string; bumps: readonly Bump[]; open: (id: string) => void }) {
  return (
    <Stack label={label} gap="sm">
      {bumps.map((b) => (
        <Press key={b.id} label={`${b.siteName}: ${b.title}`} variant="outline" width="fill" onPress={() => open(b.id)}>
          <Stack gap="xs">
            <Stack direction="row" gap="sm" align="center" start={<Text weight="medium">{`${b.siteName}: ${b.title}`}</Text>} end={<Badge label={STATE[b.state] ?? b.state} color={bumpTone(b.state)} />} />
            <Text size="sm" color="muted">{b.summary || b.reason}</Text>
          </Stack>
        </Press>
      ))}
    </Stack>
  );
}

type Props = {
  bump: Bump; ai: boolean; question: string;
  points: readonly { id: string; point: string; quote: string }[];
  documents: readonly { id: string; title: string; url: string; saved: string; error: string }[];
  notes: readonly { id: string; who: string; text: string; at: string }[];
  decide: (state: string) => void; type: (question: string) => void; ask: () => void; again: () => void;
};
export function BumpView({ bump: b, ai, question, points, documents, notes, decide, type, ask, again }: Props) {
  const waiting = notes[notes.length - 1]?.who === "you";
  return (
    <Stack gap="lg" label={`${b.siteName}: ${b.title}`}>
      <Stack direction="row" gap="sm" align="center"><Text size="xl" role="heading">{`${b.siteName}: ${b.title}`}</Text><Badge label={STATE[b.state] ?? b.state} color={bumpTone(b.state)} /></Stack>
      <Text>{b.reason}</Text>
      <Stack direction="row" gap="sm">
        {b.kind === "terms" && b.state !== "accepted" && <Press label="Accept these terms" color="accent" onPress={() => decide("accepted")} />}
        {b.kind === "terms" && b.state !== "refused" && <Press label="Refuse these terms" onPress={() => decide("refused")} />}
        {b.kind !== "terms" && b.state === "new" && <Press label="Mark as dealt with" color="accent" onPress={() => decide("done")} />}
        {b.state !== "new" && <Press label="Look at it again" onPress={() => decide("new")} />}
      </Stack>
      {b.kind === "terms" && <Text size="sm" color="muted">Accepting covers this site and this wording, for every customer. Refusing means the form is never used, and requests go by email where that is on.</Text>}

      <Section title="What the AI makes of it">
        {!ai && <Text color="muted">Add an Anthropic key to get this</Text>}
        {b.reading && <Text color="muted">Reading it now</Text>}
        {b.summary !== "" && <Surface label="What the AI makes of it"><Stack>
          <Text>{b.summary}</Text>
          {points.map((p) => <Stack key={p.id} label={p.point} gap="xs"><Text weight="medium">{p.point}</Text>{p.quote !== "" && <Text size="sm" color="muted">{`“${p.quote}”`}</Text>}</Stack>)}
          <Text weight="medium">{`Suggestion: ${b.suggestion}`}</Text>
          <Text size="sm">{b.why}</Text>
        </Stack></Surface>}
        {ai && b.summary !== "" && !b.reading && <Stack direction="row"><Press label="Read it again" onPress={again} /></Stack>}
      </Section>

      {ai && <Section title="Ask about it">
        <Stack label="Questions and answers">{notes.map((n) => <Stack key={n.id} gap="xs"><Text size="xs" color="muted">{`${n.who === "you" ? "You" : "AI"} · ${when(n.at)}`}</Text><Text>{n.text}</Text></Stack>)}</Stack>
        {waiting && <Text color="muted">Looking for the answer</Text>}
        <Input label="Question" placeholder="Can they sue our customer?" width="fill" value={question} onChange={type} onSubmit={ask} />
        <Stack direction="row"><Press label="Ask" color="accent" disabled={question.trim() === "" || waiting} onPress={ask} /></Stack>
      </Section>}

      {b.wording !== "" && <Section title="Exact wording on the form"><Surface label="Exact wording on the form"><Text>{b.wording}</Text></Surface></Section>}
      <Section title="What was collected"><Surface label="What was collected"><Stack>
        <FieldRow label="First met" value={when(b.first)} />
        <FieldRow label="Met" value={`${b.times} ${b.times === 1 ? "time" : "times"}, last ${when(b.last)}`} />
        {b.picture !== "" && <Link label="Picture of the page" href={b.picture} />}
        {b.savedPage !== "" && <Link label="Text of the page" href={b.savedPage} />}
        {b.pageUrl !== "" && <Link label="Open the live page" href={b.pageUrl} />}
        {documents.map((d) => d.saved !== ""
          ? <Link key={d.id} label={`Saved copy: ${d.title}`} href={d.saved} />
          : <Link key={d.id} label={`${d.title} (no copy: ${d.error})`} href={d.url} />)}
      </Stack></Surface></Section>
    </Stack>
  );
}
