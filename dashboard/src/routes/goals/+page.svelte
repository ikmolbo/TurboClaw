<script lang="ts">
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import { agentName, api, change, live, url, type Saved, type SingleTask } from '#lib/app/live.svelte.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { dayName, goalStatus, progress, when } from '#lib/app/format.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const s = $derived(live.state!);
	const statuses = { todo: 'Given', doing: 'Started', waiting: 'Needs an answer', done: 'Done', dropped: 'Dropped' };
	const isOpen = (t: SingleTask) => t.status !== 'done' && t.status !== 'dropped';
	let answers = $state<Record<number, string>>({});
	let draft = $state<{ agent: string; title: string; details: string } | null>(null);
	let saving = $state(false);
	const done = (work: Promise<unknown>, message: string) => change(work.then((): Saved => ({})), message);
	async function answer(t: SingleTask) {
		if (await done(api('POST', url('goal-tasks', String(t.id), 'answer'), { answer: answers[t.id] }), `Answer saved. ${agentName(t.agent)} will carry on now`)) delete answers[t.id];
	}
	async function give() {
		saving = true;
		if (await done(api('POST', 'goal-tasks', $state.snapshot(draft)), `Given to ${agentName(draft!.agent)}`)) draft = null;
		saving = false;
	}
</script>

<Page title="Goals" about="What your agents are working towards over days or weeks.">
	<ul class="flex flex-col divide-y border-y text-sm">
		{#each s.goals as g (g.id)}
			<li class="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
				<div class="min-w-48 flex-1">
					<p class="font-medium">{g.title}</p>
					<p class="text-muted-foreground">{agentName(g.agent)} · {g.status === 'active' ? progress(g) : goalStatus[g.status]}{g.wake && g.status === 'active' ? ` · ${when(g.wake)}` : ''}</p>
					{#if g.waiting.length && g.status === 'active'}<p class="pt-1"><Badge variant="destructive">Needs an answer</Badge></p>{/if}
				</div>
				<div class="text-muted-foreground w-48">
					<p>{g.done} done, {g.open} to do</p>
					{#if g.measure && g.now !== null}<p>{g.measure}: {g.now}{g.target === null ? '' : ` of ${g.target}`}</p>{/if}
				</div>
				<Button variant="outline" size="sm" href={resolve('/goals/[id]', { id: String(g.id) })} aria-label="Open: {g.title}">Open</Button>
			</li>
		{:else}
			<li class="text-muted-foreground py-4">No goals yet. Tell an agent what you want to achieve, and ask it to set up a goal with a plan.</li>
		{/each}
	</ul>

	<div class="flex flex-wrap items-center justify-between gap-4 pt-4">
		<div class="flex flex-col gap-1"><h2 class="text-lg font-semibold tracking-tight">Single tasks</h2><p class="text-muted-foreground text-sm">Jobs given to an agent by you or another agent. Finished ones are shown for a week.</p></div>
		<Button variant="outline" onclick={() => (draft = { agent: s.agents[0]?.id ?? '', title: '', details: '' })}>Give a task</Button>
	</div>
	<ul class="flex flex-col divide-y border-y text-sm">
		{#each s.tasks as t (t.id)}
			<li class="flex flex-wrap items-start gap-x-6 gap-y-3 py-4">
				<div class="min-w-48 flex-1">
					<p class="font-medium wrap-anywhere">{t.title}</p>
					<p class="text-muted-foreground">{agentName(t.agent)}{t.from ? `, for ${agentName(t.from)}` : ''}{t.due && isOpen(t) ? ` · ${dayName(t.due)}` : ''}</p>
					{#if t.said}<p class="line-clamp-4 pt-1 wrap-anywhere">{t.said}</p>{/if}
					{#if t.link}<p class="text-muted-foreground wrap-anywhere">{t.link}</p>{/if}
					{#if t.status === 'waiting'}
						<div class="flex flex-wrap gap-2 pt-2"><Input class="min-w-48 flex-1" aria-label="Your answer to: {t.title}" placeholder="Your answer" bind:value={answers[t.id]} /><Button disabled={!answers[t.id]?.trim()} onclick={() => answer(t)}>Answer</Button></div>
					{/if}
				</div>
				<Badge variant={t.status === 'waiting' ? 'destructive' : isOpen(t) ? 'default' : 'secondary'}>{statuses[t.status]}</Badge>
				{#if isOpen(t)}<Button variant="ghost" size="sm" aria-label="Drop: {t.title}" onclick={() => done(api('DELETE', url('goal-tasks', String(t.id))), 'Task dropped')}>Drop</Button>{/if}
			</li>
		{:else}
			<li class="text-muted-foreground py-4">None at the moment.</li>
		{/each}
	</ul>
</Page>

<Dialog.Root bind:open={() => draft !== null, (o) => { if (!o) draft = null; }}>
	<Dialog.Content class="max-h-[90svh] overflow-y-auto sm:max-w-xl">
		{#if draft}
			<Dialog.Header><Dialog.Title>Give a task</Dialog.Title><Dialog.Description>The agent starts on it straight away.</Dialog.Description></Dialog.Header>
			<Field.FieldGroup>
				<Field.Field><Field.FieldLabel for="task-agent">Agent</Field.FieldLabel><Pick id="task-agent" bind:value={draft.agent} options={s.agents.map((a) => ({ value: a.id, label: a.name }))} />{#if !s.agents.find((a) => a.id === draft?.agent)?.bot}<Field.FieldDescription>It has no Telegram bot, so the result will only be shown here.</Field.FieldDescription>{/if}</Field.Field>
				<Field.Field><Field.FieldLabel for="task-title">What to do</Field.FieldLabel><Input id="task-title" bind:value={draft.title} /></Field.Field>
				<Field.Field><Field.FieldLabel for="task-details">Details</Field.FieldLabel><Textarea id="task-details" class="min-h-32" placeholder="Anything it needs to know, and what good looks like" bind:value={draft.details} /></Field.Field>
			</Field.FieldGroup>
			<Dialog.Footer><Button variant="outline" onclick={() => (draft = null)}>Cancel</Button><Button disabled={!draft.title.trim() || !draft.agent || saving} onclick={give}>Give task</Button></Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
