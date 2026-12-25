import { Badge, Banner, choice, feature, FieldRow, Grid, Link, Press, Section, Stack, Surface, Text, text } from "doomed";
import { BumpList, BumpView } from "./bumps";
import { data } from "./data";
import { EventList, Number_, Pictures, RequestList, SiteList, TaskList } from "./lists";
import { proofLine, proofTone, siteTone, when } from "./words";

const TABS = ["Overview", "Bumps", "Sites", "Requests", "Activity"] as const;

export const Dashboard = feature("dashboard", {
  sync: data,
  state: { tab: choice([...TABS]), site: text(""), request: text(""), bump: text(""), question: text(""), error: text("") },
  actions: {
    show: { input: { tab: choice([...TABS]) }, run: (s, { tab }) => { s.tab = tab; s.site = ""; s.request = ""; s.bump = ""; s.error = ""; } },
    openBump: { input: { id: text() }, run: (s, { id }) => { s.tab = "Bumps"; s.bump = id; s.question = ""; s.error = ""; } },
    type: { input: { question: text() }, run: (s, { question }) => { s.question = question; } },
    ask: { run: (s, _, { mutate }) => { if (s.bump && s.question.trim()) { mutate.askAbout({ id: s.bump, question: s.question }); s.question = ""; s.error = ""; } } },
    again: { run: (s, _, { mutate }) => { mutate.readAgain({ id: s.bump }); } },
    decideBump: { input: { state: text() }, run: (s, { state }, { db, mutate }) => { const b = db.bumps.get(s.bump); s.error = ""; if (b) mutate.decideBump({ id: b.id, state, wording: b.wordingMark }); } },
    sending: { input: { on: text() }, run: (_, { on }, { mutate }) => { mutate.setSending({ on: on === "yes" }); } },
    collect: { run: (_, __, { mutate }) => { mutate.collectNow({}); } },
    openSite: { input: { id: text() }, run: (s, { id }) => { s.tab = "Sites"; s.site = id; s.request = ""; } },
    openRequest: { input: { id: text() }, run: (s, { id }) => { s.tab = "Requests"; s.request = id; s.site = ""; } },
    stop: { input: { id: text() }, run: (_, { id }, { mutate }) => { mutate.stopSite({ id }); } },
    start: { input: { id: text() }, run: (_, { id }, { mutate }) => { mutate.startSite({ id }); } },
    rehearse: { input: { id: text() }, run: (_, { id }, { mutate }) => { mutate.rehearseNow({ id }); } },
    check: { input: { id: text() }, run: (_, { id }, { mutate }) => { mutate.checkNow({ id }); } },
    decide: { input: { id: text() , yes: text() }, run: (_, { id, yes }, { db, mutate }) => { const v = db.versions.get(id); if (v) mutate.decideVersion({ site: v.site, version: v.version, yes: yes === "yes" }); } },
    use: { input: { id: text() }, run: (_, { id }, { db, mutate }) => { const v = db.versions.get(id); if (v) mutate.useVersion({ site: v.site, version: v.version }); } },
  },
  onRejected: (s, rejection) => { s.error = rejection.error; },

  view: (s, a, db) => {
    const now = db.overview.get("now");
    if (!now) return <Text color="muted">{db.sync.error ? `Cannot load: ${db.sync.error}` : "Loading"}</Text>;
    const newest = <T extends { id: string }>(list: readonly T[]) => [...list].sort((x, y) => (x.id < y.id ? 1 : -1));
    const sites = [...db.sites.all()].sort((x, y) => x.name.localeCompare(y.name));
    const requests = [...db.requests.all()].sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1));
    const name = (id: string) => db.sites.get(id)?.name ?? "";
    const tasks = [...db.tasks.all()].sort((x, y) => (x.at < y.at ? 1 : -1));
    const site = s.site ? db.sites.get(s.site) : undefined;
    const bumps = [...db.bumps.all()].sort((x, y) => x.siteName.localeCompare(y.siteName));
    const bump = s.bump ? db.bumps.get(s.bump) : undefined;
    const toLook = bumps.filter((b) => b.state === "new"), decided = bumps.filter((b) => b.state !== "new");
    const request = s.request ? db.requests.get(s.request) : undefined;

    const overview = () => {
      const questions = tasks.filter((t) => t.question), stuck = tasks.filter((t) => !t.question);
      const proposed = db.versions.all().filter((v) => v.status === "proposed");
      const trouble = sites.filter((x) => x.state !== "Working");
      return (
        <Stack gap="lg">
          {now.healthy
            ? <Banner title="Everything is running" message={`Last look at the schedule: ${when(now.lastTick)}`} color="success" />
            : <Banner title="Something needs attention" message={now.problems} color="danger" />}
          {now.sendingOn
            ? <Banner title="Sending requests" message="Every request goes out as soon as it is ready" color="success" action={{ label: "Only collect", onPress: () => a.sending({ on: "no" }) }} />
            : <Banner title="Collecting only" message="Every site is searched and rehearsed, and nothing is sent" color="info" action={{ label: "Start sending", onPress: () => a.sending({ on: "yes" }) }} />}
          {toLook.length > 0 && <Stack direction="row"><Press label={`Look at ${toLook.length} ${toLook.length === 1 ? "bump" : "bumps"}`} color="accent" onPress={() => a.show({ tab: "Bumps" })} /></Stack>}
          <Grid columns="auto" minColumnWidth={140} gap="sm" label="Requests by stage">
            <Number_ label="Looking for the listing" value={now.looking} />
            <Number_ label="Being sent" value={now.sending} />
            <Number_ label="Sent, rechecking" value={now.watching} />
            <Number_ label="Proven gone" value={now.gone} />
            <Number_ label="Could not finish" value={now.unfinished} />
            <Number_ label="Not listed" value={now.notListed} />
          </Grid>
          {proposed.length > 0 && <Section title="New scripts to approve">
            {proposed.map((v) => <Press key={v.id} label={`Review ${name(v.site)}`} color="accent" onPress={() => a.openSite({ id: v.site })} />)}
          </Section>}
          {questions.length > 0 && <Section title="Questions"><TaskList label="Questions" tasks={questions} link="Answer" /></Section>}
          {stuck.length > 0 && <Section title="Could not finish"><TaskList label="Could not finish" tasks={stuck.slice(0, 20)} link="Open" /></Section>}
          {trouble.length > 0 && <Section title="Sites with trouble"><SiteList sites={trouble} open={(id) => a.openSite({ id })} /></Section>}
          <Section title="Latest"><EventList label="Latest" events={newest(db.events.all()).slice(0, 8)} names={name} /></Section>
          <Text size="sm" color="muted">{`AI repairs in the last 30 days: ${now.modelCalls} calls, about ${now.modelCost}`}</Text>
        </Stack>
      );
    };

    const bumpsView = () => (
      <Stack gap="lg">
        <Stack direction="row"><Press label="Collect from every site now" onPress={() => a.collect()} /></Stack>
        <Section title="To look at">{toLook.length ? <BumpList label="To look at" bumps={toLook} open={(id) => a.openBump({ id })} /> : <Text color="muted">Nothing to look at</Text>}</Section>
        {decided.length > 0 && <Section title="Decided"><BumpList label="Decided" bumps={decided} open={(id) => a.openBump({ id })} /></Section>}
      </Stack>
    );
    const byId = (x: { id: string }, y: { id: string }) => (x.id < y.id ? -1 : 1);
    const bumpView = (b: NonNullable<typeof bump>) => (
      <BumpView bump={b} ai={now.ai} question={s.question} points={[...db.points.by("byBump", b.id)].sort(byId)} documents={[...db.documents.by("byBump", b.id)].sort(byId)} notes={[...db.notes.by("byBump", b.id)].sort(byId)}
        decide={(state) => a.decideBump({ state })} type={(question) => a.type({ question })} ask={() => a.ask()} again={() => a.again()} />
    );

    const siteView = (x: NonNullable<typeof site>) => (
      <Stack gap="lg" label={x.name}>
        <Stack direction="row" gap="sm" align="center"><Text size="xl" role="heading">{x.name}</Text><Badge label={x.state} color={siteTone(x.state)} /></Stack>
        {x.reason !== "" && <Text>{x.reason}</Text>}
        <Surface label="Numbers"><Stack>
          <FieldRow label="Form works" value={x.formRating} />
          <FieldRow label="Proven gone" value={x.goneRating} />
          <FieldRow label="Script in use" value={`Version ${x.version}, ${x.origin}`} />
          <FieldRow label="Finds listings by itself" value={x.searchable ? "Yes" : "Not yet"} />
          <FieldRow label="Last daily rehearsal" value={when(x.checkedAt) || "Not yet"} />
          {x.until !== "" && <FieldRow label="Trying again" value={when(x.until)} />}
        </Stack></Surface>
        <Stack direction="row" gap="sm">
          {x.stopped ? <Press label="Start this site" color="accent" onPress={() => a.start({ id: x.id })} /> : <Press label="Stop this site" onPress={() => a.stop({ id: x.id })} />}
          {!x.stopped && <Press label="Rehearse now" onPress={() => a.rehearse({ id: x.id })} />}
        </Stack>
        <Section title="Script versions"><Surface><Stack divided>
          {[...db.versions.by("bySite", x.id)].sort((p, q) => q.version - p.version).map((v) => (
            <Stack key={v.id} label={`Version ${v.version}`} gap="xs">
              <Text weight="medium">{`Version ${v.version}: ${v.status}`}</Text>
              <Text size="sm" color="muted">{`${v.origin} · ${when(v.at)}`}</Text>
              {v.changes !== "" && <Text size="sm" mono>{v.changes}</Text>}
              {v.status === "proposed" && <Stack direction="row" gap="sm">
                <Press label={`Approve version ${v.version}`} color="accent" onPress={() => a.decide({ id: v.id, yes: "yes" })} />
                <Press label={`Reject version ${v.version}`} onPress={() => a.decide({ id: v.id, yes: "no" })} />
              </Stack>}
              {v.status === "old" && <Press label={`Go back to version ${v.version}`} onPress={() => a.use({ id: v.id })} />}
            </Stack>
          ))}
        </Stack></Surface></Section>
        {db.bumps.by("bySite", x.id).length > 0 && <Section title="Bumps"><BumpList label="Bumps" bumps={db.bumps.by("bySite", x.id)} open={(id) => a.openBump({ id })} /></Section>}
        {db.obstacles.by("bySite", x.id).length > 0 && <Section title="What the site puts in the way">
          <Surface label="What the site puts in the way"><Stack>{db.obstacles.by("bySite", x.id).map((o) => <FieldRow key={o.id} label={o.title} value={`${o.times} ${o.times === 1 ? "time" : "times"}, last ${when(o.last)}`} />)}</Stack></Surface>
          <Link label="Download the dated list for all sites" href={`${now.origin}/obstacles.csv`} />
        </Section>}
        <Section title="What happened"><EventList label="What happened" events={newest(db.events.by("bySite", x.id)).slice(0, 40)} /></Section>
        <Section title="Pictures"><Pictures captures={newest(db.captures.by("bySite", x.id)).slice(0, 12)} /></Section>
      </Stack>
    );

    const requestView = (r: NonNullable<typeof request>) => {
      const task = db.tasks.by("byRequest", r.id)[0];
      return (
        <Stack gap="lg" label={`${r.siteName} for ${r.person}`}>
          <Stack direction="row" gap="sm" align="center"><Text size="xl" role="heading">{`${r.siteName} for ${r.person}`}</Text><Badge label={r.proof} color={proofTone(r.proof)} /></Stack>
          {task && <TaskList label="Open question" tasks={[task]} link={task.question ? "Answer" : "Open"} />}
          <Surface label="Facts"><Stack>
            <FieldRow label="Now" value={r.status} />
            <FieldRow label="Round" value={String(r.round)} />
            {r.sentAt !== "" && <FieldRow label="Sent" value={when(r.sentAt)} />}
            {r.due !== "" && <FieldRow label="Site must answer by" value={when(r.due)} />}
            {r.nextAt !== "" && <FieldRow label="Next look" value={when(r.nextAt)} />}
          </Stack></Surface>
          {r.sentAt !== "" && r.nextAt !== "" && <Stack direction="row"><Press label="Recheck now" color="accent" onPress={() => a.check({ id: r.id })} /></Stack>}
          <Section title="Timeline"><EventList label="Timeline" events={newest(db.events.by("byRequest", r.id)).reverse()} /></Section>
          <Section title="Dated proof">
            <Stack label="Dated proof" gap="xs">{newest(db.evidence.by("byRequest", r.id)).reverse().map((e) => <Text key={e.id} size="sm">{`${when(e.at)}: ${proofLine(e)}`}</Text>)}</Stack>
          </Section>
          <Section title="Pictures"><Pictures captures={newest(db.captures.by("byRequest", r.id))} /></Section>
        </Stack>
      );
    };

    return (
      <Stack gap="lg" maxWidth={920}>
        <Stack direction="row" gap="sm" align="center" label="Pages"
          start={<Stack direction="row" gap="xs">{TABS.map((tab) => <Press key={tab} label={tab} variant="ghost" selected={s.tab === tab} onPress={() => a.show({ tab })} />)}</Stack>}
          end={<Link label="Add a person" href={`${now.origin}/people`} />} />
        {!db.sync.online && <Banner message="Offline. Showing what was loaded last" color="warning" />}
        {s.error !== "" && <Banner title="That did not work" message={s.error} color="danger" />}
        {s.tab === "Overview" && overview()}
        {s.tab === "Bumps" && (bump ? bumpView(bump) : bumpsView())}
        {s.tab === "Sites" && (site ? siteView(site) : <SiteList sites={sites} open={(id) => a.openSite({ id })} />)}
        {s.tab === "Requests" && (request ? requestView(request) : <RequestList requests={requests} open={(id) => a.openRequest({ id })} />)}
        {s.tab === "Activity" && <EventList label="Activity" events={newest(db.events.all()).slice(0, 200)} names={name} />}
      </Stack>
    );
  },
});
