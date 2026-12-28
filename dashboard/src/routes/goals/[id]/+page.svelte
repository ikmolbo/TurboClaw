<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import Unsaved from '#lib/app/Unsaved.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import Confirm from '#lib/app/Confirm.svelte';
	import { agentName, api, change, live, showError, url, type GoalDetail, type Saved } from '#lib/app/live.svelte.js';
	import { dayName, goalStatus, moment, progress, when } from '#lib/app/format.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';

	const id = $derived(page.params.id ?? '');
	const goal = $derived(live.state!.goals.find((g) => String(g.id) === id));
	let detail = $state<GoalDetail | null>(null);
	let answers = $state<Record<number, string>>({});
	let editing = $state({ open: false, plan: '', why: '' });
	let ending = $state(false);

	const load = () => api<GoalDetail>('GET', url('goals', id)).then((d) => (detail = d), showError);
	// Again whenever the goal, as shown in the list, changes
	const version = $derived(JSON.stringify(goal));
	$effect(() => {
		void version;
		if (id && goal) load();
	});

	const save = async (work: Promise<unknown>, message: string) => {
		const done = await change(work.then((): Saved => ({})), message);
		if (done) await load();
		return done;
	};
	const setStatus = (status: string, message: string) => save(api('PUT', url('goals', id, 'status'), { status }), message);
	async function answer(task: number) {
		if (await save(api('POST', url('goal-tasks', String(task), 'answer'), { answer: answers[task] }), (goal!.status === 'active' || goal!.waiting.find((t) => t.id === task)?.single) ? `Answer saved. ${agentName(goal!.waiting.find((t) => t.id === task)?.agent ?? goal!.agent)} will carry on now` : 'Answer saved')) delete answers[task];
	}
	async function savePlan() {
		if (await save(api('PUT', url('goals', id, 'plan'), { plan: editing.plan, why: editing.why, before: detail!.plan }), 'Plan saved')) editing.open = false;
	}

	const periods = [{ value: '1', label: 'Every day' }, { value: '7', label: 'Every week' }, { value: '10', label: 'Every 10 days' }, { value: '14', label: 'Every 2 weeks' }, { value: '30', label: 'Every month' }, { value: 'never', label: 'Never' }];
	const reviewEvery = $derived(String(goal?.reviewEvery ?? 'never'));
	const setReview = (value: string) => save(api('PUT', url('goals', id, 'review'), { days: value === 'never' ? null : Number(value) }), 'Review period saved');

	let rules = $state<string | null>(null);
	const saveRules = async () => {
		if (await save(api('PUT', url('goals', id, 'review'), { rules }), 'Rules saved')) rules = null;
	};

	type Task = GoalDetail['tasks'][number];
	const repeats = (t: Task) => ({ day: 'Every day', weekday: 'Every weekday', week: 'Every week' })[t.every!] ?? `Every ${t.every!.split(',').join(', ')}`;
	const about = (t: Task) => {
		const parts: string[] = [];
		parts.push(agentName(t.agent));
		if (t.routine) {
			parts.push(repeats(t), `${t.routine.done} done`);
			if (t.routine.missed) parts.push(`${t.routine.missed} missed`);
			if (t.routine.isDueNow) parts.push(`${t.routine.isDoneNow ? 'done' : 'not done yet'} ${t.every === 'week' ? 'this week' : 'today'}`);
		} else if (t.due) parts.push(`Due ${dayName(t.due)}`);
		const first = detail!.tasks.find((o) => o.id === t.after_id && o.status !== 'done' && o.status !== 'dropped');
		if (first) parts.push(`After “${first.title}”`);
		return parts.join(' · ');
	};
	const open = $derived(detail?.tasks.filter((t) => t.status !== 'done' && t.status !== 'dropped') ?? []);
	const groups = $derived([
		{ title: 'Under way', tasks: open.filter((t) => t.status === 'doing' || t.status === 'waiting'), none: 'Nobody is in the middle of anything.' },
		{ title: 'To do', tasks: open.filter((t) => t.status === 'todo'), none: 'Nothing lined up.' }
	]);
	// A repeated task is done many times. Any other only once: what was sent back and done again shows its latest result
	const done = $derived.by(() => {
		const tasks = new Map(detail?.tasks.map((t) => [t.id, t]));
		const seen: number[] = [];
		return (detail?.log ?? []).filter((e) => e.kind === 'done').map((entry) => ({ entry, task: entry.task === null ? undefined : tasks.get(entry.task) })).filter(({ task }) => {
			if (!task || task.every) return true;
			if (task.status !== 'done' || seen.includes(task.id)) return false;
			seen.push(task.id);
			return true;
		});
	});
	const isOver = $derived(goal?.status === 'done' || goal?.status === 'dropped');
	let showAll = $state(false);
	const kinds: Record<string, string> = { status: 'Status', plan: 'Plan changed', started: 'Started', done: 'Done', waiting: 'Needs an answer', answer: 'Answer', decision: 'Decision', note: 'Note', measure: 'Measured', review: 'Review', auto: 'From TurboClaw' };
	const who = (by: string) => (by === 'person' ? 'You' : by === 'turboclaw' ? 'TurboClaw' : agentName(by));
	const isAddress = (link: string) => /^https?:\/\//.test(link);
</script>

{#snippet link(to: string | null)}
	{#if to}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		{#if isAddress(to)}<a class="underline wrap-anywhere" href={to} target="_blank" rel="noreferrer">{to}</a>{:else}<span class="font-mono wrap-anywhere">{to}</span>{/if}
	{/if}
{/snippet}

<Unsaved changed={rules !== null && rules !== goal?.rules} />
{#if !goal}
	<Page title="Goal not found"><Button class="w-fit" href={resolve('/goals')}>All goals</Button></Page>
{:else}
	<Page title={goal.title} about="{agentName(goal.agent)} · {goal.status === 'active' ? progress(goal) : goalStatus[goal.status]}{goal.due ? ` · until ${dayName(goal.due)}` : ''} · {goal.wake ? `Works on it ${when(goal.wake).toLowerCase()}` : 'Works on it only when asked'}">
		{#snippet actions()}
			{#if goal.status === 'active'}<Button variant="outline" onclick={() => setStatus('paused', 'Goal paused')}>Pause</Button>
			{:else}<Button onclick={() => setStatus('active', 'Goal under way')}>{goal.status === 'draft' ? 'Agree and start' : 'Start again'}</Button>{/if}
			{#if goal.status === 'active' || goal.status === 'paused'}<Button variant="outline" onclick={() => setStatus('done', 'Goal finished')}>Finish</Button>{/if}
			{#if goal.status !== 'done' && goal.status !== 'dropped'}<Button variant="destructive" onclick={() => (ending = true)}>Drop</Button>{/if}
		{/snippet}

		{#if goal.stopped}<p class="text-destructive text-sm">TurboClaw paused this. {goal.stopped}.</p>{/if}
		{#each goal.waiting as t (t.id)}
			<Card.Root>
				<Card.Header><Card.Title>{t.title}</Card.Title><Card.Description class="wrap-anywhere">{t.agent === goal.agent ? '' : `${agentName(t.agent)}: `}{t.reason}</Card.Description></Card.Header>
				<Card.Content class="flex flex-wrap gap-2">
					<Input class="min-w-48 flex-1" aria-label="Your answer" placeholder="Your answer" bind:value={answers[t.id]} />
					<Button disabled={!answers[t.id]?.trim()} onclick={() => answer(t.id)}>Answer</Button>
				</Card.Content>
			</Card.Root>
		{/each}

		{#if goal.outcome || goal.measure}
			<div class="flex flex-col gap-1 text-sm">
				{#if goal.outcome}<p>{goal.outcome}</p>{/if}
				{#if goal.measure}<p class="text-muted-foreground">{goal.measure}: {goal.now ?? 'not measured yet'}{goal.target === null ? '' : `, target ${goal.target}`}{goal.first !== null && goal.first !== goal.now ? `, from ${goal.first}` : ''}</p>{/if}
			</div>
		{/if}

		{#if !detail}<p class="text-muted-foreground text-sm">Loading…</p>{:else}
			<Tabs.Root value="tasks" class="gap-6">
				<div class="overflow-x-auto"><Tabs.List><Tabs.Trigger value="tasks">Tasks</Tabs.Trigger><Tabs.Trigger value="plan">Plan</Tabs.Trigger><Tabs.Trigger value="history">History</Tabs.Trigger>{#if !isOver}<Tabs.Trigger value="settings">Settings</Tabs.Trigger>{/if}</Tabs.List></div>
				<Tabs.Content value="tasks" class="flex flex-col gap-8">
					{#each groups as g (g.title)}
						<section class="flex flex-col gap-2">
							<h2 class="text-sm font-medium">{g.title} <span class="text-muted-foreground font-normal">{g.tasks.length}</span></h2>
							<ul class="flex flex-col divide-y border-y text-sm">
								{#each g.tasks as t (t.id)}
									<li class="flex items-start gap-4 py-3">
										<div class="min-w-0 flex-1">
											<p class="wrap-anywhere">{t.title}</p>
											<p class="text-muted-foreground">{about(t)}</p>
											{#if t.details}<details class="text-muted-foreground"><summary class="cursor-pointer">Details</summary><p class="pt-1 wrap-anywhere whitespace-pre-line">{t.details}</p></details>{/if}
										</div>
										{#if t.status === 'waiting'}<Badge variant="destructive">Needs an answer</Badge>{/if}
										{#if t.single}<Button variant="ghost" size="sm" aria-label="Drop: {t.title}" onclick={() => save(api('DELETE', url('goal-tasks', String(t.id))), 'Task dropped')}>Drop</Button>{/if}
									</li>
								{:else}<li class="text-muted-foreground py-3">{g.none}</li>{/each}
							</ul>
						</section>
					{/each}
					<section class="flex flex-col gap-2">
						<h2 class="text-sm font-medium">Done <span class="text-muted-foreground font-normal">{done.length}</span></h2>
						<ul class="flex flex-col divide-y border-y text-sm">
							{#each showAll ? done : done.slice(0, 10) as { entry: e, task: t } (e.id)}
								<li class="py-3">
									{#if t}<p class="wrap-anywhere">{t.title}</p>{/if}
									<p class="text-muted-foreground">{who(e.by)} · {moment(e.at)}</p>
									<p class="line-clamp-4 pt-1 wrap-anywhere">{e.text}</p>
									{#if e.link}<p class="text-muted-foreground">{@render link(e.link)}</p>{/if}
								</li>
							{:else}<li class="text-muted-foreground py-3">Nothing yet.</li>{/each}
						</ul>
						{#if done.length > 10 && !showAll}<Button class="w-fit" variant="ghost" size="sm" onclick={() => (showAll = true)}>Show all {done.length}</Button>{/if}
					</section>
				</Tabs.Content>
				<Tabs.Content value="plan" class="flex flex-col gap-4 text-sm">
					<p class="wrap-anywhere whitespace-pre-wrap">{detail.plan || 'No plan yet.'}</p>
					<Button class="w-fit" variant="outline" onclick={() => (editing = { open: true, plan: detail!.plan, why: '' })}>Edit plan</Button>
				</Tabs.Content>
				<Tabs.Content value="history">
					<ul class="flex flex-col divide-y border-y text-sm">
						{#each detail.log as e (e.id)}<li class="py-3"><p class="wrap-anywhere">{e.kind === 'status' ? goalStatus[e.text as keyof typeof goalStatus] : e.value !== null ? `${e.value} ${e.text}` : e.text}</p><p class="text-muted-foreground">{kinds[e.kind]} · {who(e.by)} · {moment(e.at)} {@render link(e.link)}</p></li>{/each}
					</ul>
				</Tabs.Content>
				{#if !isOver}
				<Tabs.Content value="settings">
					<Field.FieldGroup class="grid gap-4 md:grid-cols-2">
					<Field.Field>
						<Field.FieldLabel for="review">Review progress</Field.FieldLabel>
						<Pick id="review" bind:value={() => reviewEvery, setReview} options={periods.some((p) => p.value === reviewEvery) ? periods : [...periods, { value: reviewEvery, label: `Every ${reviewEvery} days` }]} />
						<Field.FieldDescription>{agentName(goal.agent)} checks what’s working.{goal.nextReview ? ` Next: ${dayName(goal.nextReview)}.` : ''}</Field.FieldDescription>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="ask">When the plan should change</Field.FieldLabel>
						<Pick id="ask" bind:value={() => (goal.askFirst ? 'ask' : 'self'), (v) => save(api('PUT', url('goals', id, 'review'), { askFirst: v === 'ask' }), 'Saved')} options={[{ value: 'self', label: 'Change it and carry on' }, { value: 'ask', label: 'Ask me first' }]} />
						<Field.FieldDescription>It’s told not to change your aim or end date by itself.</Field.FieldDescription>
					</Field.Field>
						<Field.Field class="md:col-span-2">
							<Field.FieldLabel for="rules">Rules for this goal</Field.FieldLabel>
							<Textarea id="rules" rows={2} placeholder="Optional. For example: publish without asking, but check with me before spending money." bind:value={() => rules ?? goal.rules, (v) => (rules = v)} />
							<Field.FieldDescription>For this goal, these come before the agent’s general instructions.</Field.FieldDescription>
							{#if rules !== null && rules !== goal.rules}<div class="flex gap-2"><Button size="sm" onclick={saveRules}>Save rules</Button><Button size="sm" variant="ghost" onclick={() => (rules = null)}>Cancel</Button></div>{/if}
						</Field.Field>
					</Field.FieldGroup>
				</Tabs.Content>
				{/if}
			</Tabs.Root>
		{/if}
	</Page>
{/if}

<Dialog.Root bind:open={editing.open}>
	<Dialog.Content class="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
		<Dialog.Header><Dialog.Title>Edit plan</Dialog.Title><Dialog.Description>The agent is told about the change, and why, before it next works on this.</Dialog.Description></Dialog.Header>
		<Field.FieldGroup>
			<Field.Field><Field.FieldLabel for="plan">Plan</Field.FieldLabel><Textarea id="plan" class="min-h-64" bind:value={editing.plan} /></Field.Field>
			<Field.Field><Field.FieldLabel for="why">Why it’s changing</Field.FieldLabel><Input id="why" bind:value={editing.why} /></Field.Field>
		</Field.FieldGroup>
		<Dialog.Footer><Button variant="outline" onclick={() => (editing.open = false)}>Cancel</Button><Button onclick={savePlan}>Save plan</Button></Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
<Confirm bind:open={ending} title="Drop this goal?" text="{goal ? agentName(goal.agent) : 'The agent'} will stop working on it. Its history is kept, and you can start it again." action="Drop goal" onconfirm={() => setStatus('dropped', 'Goal dropped')} />
