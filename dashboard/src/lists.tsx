import { Badge, Link, Press, Stack, Surface, Text } from "doomed";
import { proofTone, siteTone, when } from "./words";

export function Number_({ label, value }: { key?: string; label: string; value: number }) {
  return (
    <Surface label={label} padding="sm">
      <Stack gap="xs"><Text size="xl" weight="bold">{String(value)}</Text><Text size="sm" color="muted">{label}</Text></Stack>
    </Surface>
  );
}

type Event = { id: string; at: string; level: string; text: string; site: string };
export function EventList({ label, events, names }: { label: string; events: readonly Event[]; names?: (id: string) => string }) {
  if (!events.length) return <Text color="muted">Nothing yet</Text>;
  return (
    <Surface label={label}>
      <Stack divided>
        {events.map((e) => (
          <Stack key={e.id} label={e.text} gap="xs">
            <Stack direction="row" gap="sm" align="center">
              <Text size="xs" color="muted">{[when(e.at), names?.(e.site)].filter(Boolean).join(" · ")}</Text>
              {e.level !== "info" && <Badge label={e.level === "alert" ? "Alert" : "Warning"} color={e.level === "alert" ? "danger" : "warning"} />}
            </Stack>
            <Text size="sm">{e.text}</Text>
          </Stack>
        ))}
      </Stack>
    </Surface>
  );
}

type Site = { id: string; name: string; state: string; reason: string; version: number; formRating: string; goneRating: string; searchable: boolean };
export function SiteList({ sites, open }: { sites: readonly Site[]; open: (id: string) => void }) {
  return (
    <Stack label="Sites" gap="sm">
      {sites.map((s) => (
        <Press key={s.id} label={s.name} variant="outline" width="fill" onPress={() => open(s.id)}>
          <Stack gap="xs">
            <Stack direction="row" gap="sm" align="center" start={<Text weight="medium">{s.name}</Text>} end={<Badge label={s.state} color={siteTone(s.state)} />} />
            <Text size="sm" color="muted">{`Form works ${s.formRating} · Proven gone ${s.goneRating} · Version ${s.version}${s.searchable ? "" : " · No automatic search yet"}`}</Text>
            {s.reason !== "" && <Text size="sm">{s.reason}</Text>}
          </Stack>
        </Press>
      ))}
    </Stack>
  );
}

type Request = { id: string; person: string; siteName: string; status: string; proof: string; nextAt: string };
export function RequestList({ requests, open }: { requests: readonly Request[]; open: (id: string) => void }) {
  if (!requests.length) return <Text color="muted">No requests yet</Text>;
  return (
    <Stack label="Requests" gap="sm">
      {requests.map((r) => (
        <Press key={r.id} label={`${r.siteName} for ${r.person}`} variant="outline" width="fill" onPress={() => open(r.id)}>
          <Stack gap="xs">
            <Stack direction="row" gap="sm" align="center" start={<Text weight="medium">{`${r.siteName} for ${r.person}`}</Text>} end={<Badge label={r.proof} color={proofTone(r.proof)} />} />
            <Text size="sm" color="muted">{`${r.status}${r.nextAt ? ` · Next look ${when(r.nextAt)}` : ""}`}</Text>
          </Stack>
        </Press>
      ))}
    </Stack>
  );
}

type Task = { id: string; title: string; reason: string; siteName: string; at: string; url: string };
export function TaskList({ label, tasks, link }: { label: string; tasks: readonly Task[]; link: string }) {
  return (
    <Surface label={label}>
      <Stack divided>
        {tasks.map((t) => (
          <Stack key={t.id} label={`${t.siteName}: ${t.title}`} gap="xs">
            <Text weight="medium">{`${t.siteName}: ${t.title}`}</Text>
            <Text size="sm" color="muted">{`${t.reason} · ${when(t.at)}`}</Text>
            <Link label={link} href={t.url} />
          </Stack>
        ))}
      </Stack>
    </Surface>
  );
}

export function Pictures({ captures }: { captures: readonly { id: string; label: string; at: string; url: string }[] }) {
  if (!captures.length) return <Text color="muted">No pictures yet</Text>;
  return <Stack label="Pictures" gap="xs">{captures.map((c) => <Link key={c.id} label={`${c.label}, ${when(c.at)}`} href={c.url} />)}</Stack>;
}
