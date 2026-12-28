<script lang="ts">
	import { toast } from 'svelte-sonner';
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import Confirm from '#lib/app/Confirm.svelte';
	import RunSheet from '#lib/app/RunSheet.svelte';
	import { agentName, api, change, live, refresh, showError, url, type Job, type JobInput, type Saved } from '#lib/app/live.svelte.js';
	import { everyOptions, fromCron, moment, needsTime, toCron, when, zoneName } from '#lib/app/format.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as InputGroup from '#lib/components/ui/input-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { PlusSignIcon } from '@hugeicons/core-free-icons';

	const s = $derived(live.state!);
	const blank = (): JobInput => ({ name: '', type: 'agent-message', agent: s.agents[0]?.id ?? '', message: '', command: '', cron: '0 9 * * 1-5', enabled: true, check: '', replyTo: String(s.settings.users[0] ?? '') });
	let draft = $state<JobInput>(blank());
	let editing = $state('');
	let every = $state('');
	let time = $state('');
	let custom = $state('');
	let open = $state(false);
	let deleting = $state(false);
	let saving = $state(false);
	let testing = $state(false);
	let tested = $state<{ result: 'pass' | 'quiet' | 'broken'; output: string } | null>(null);
	let run = $state('');
	const cron = $derived(every === 'Custom' ? custom : toCron(every, time));
	const ready = $derived(draft.name.trim() && cron.trim() && (draft.type === 'command' ? draft.command.trim() : draft.agent && (draft.type === 'heartbeat' || draft.message.trim())));

	function edit(job?: Job) {
		draft = job ? { name: job.name, type: job.type, agent: job.agent, message: job.message, command: job.command, cron: job.cron, enabled: job.enabled, check: job.check, replyTo: job.replyTo } : blank();
		editing = job?.id ?? '';
		({ every, time } = fromCron(draft.cron));
		custom = draft.cron;
		tested = null;
		open = true;
	}
	async function save() {
		saving = true;
		const body = { ...$state.snapshot(draft), cron };
		const result = await change(editing ? api<Saved>('PUT', url('jobs', editing), body) : api<Saved>('POST', 'jobs', body), 'Schedule saved');
		saving = false;
		if (result) open = false;
	}
	async function remove() {
		if (await change(api<Saved>('DELETE', url('jobs', editing)), 'Schedule deleted')) open = false;
	}
	const toggle = (job: Job, on: boolean) => change(api<Saved>('PUT', url('jobs', job.id, 'enabled'), { enabled: on }), on ? `${job.name} is on` : `${job.name} is paused`);
	async function runNow(job: Job) {
		try {
			await api('POST', url('jobs', job.id, 'run'), {});
			toast.success(`${job.name} started`);
			await refresh();
		} catch (error) {
			showError(error);
		}
	}
	async function test() {
		testing = true;
		tested = null;
		try {
			tested = await api('POST', 'test-check', { command: draft.check });
		} catch (error) {
			showError(error);
		}
		testing = false;
	}
	const results = { ok: 'Finished', quiet: 'Nothing to do', stopped: 'Stopped', failed: 'Failed', broken: 'Failed' };
</script>

<Page title="Schedules" about="Things your agents do on a schedule. Times are {zoneName(s.timezone)}.">
	{#snippet actions()}<Button onclick={() => edit()}><HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} data-icon="inline-start" />New schedule</Button>{/snippet}
	<ul class="flex flex-col divide-y border-y text-sm">
		{#each s.jobs as job (job.id)}
			<li class="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
				<Switch bind:checked={() => job.enabled, (on) => toggle(job, on)} aria-label="{job.name} on or off" />
				<div class="min-w-48 flex-1">
					<p class="font-medium">{job.name}</p>
					<p class="text-muted-foreground">{job.type === 'command' ? 'Command' : agentName(job.agent)} · {when(job.cron)}</p>
					{#if job.problem}<p class="text-destructive line-clamp-3 pt-1 wrap-anywhere">{job.problem}</p>{/if}
				</div>
				<div class="text-muted-foreground w-56">
					{#if job.running}<p>Working now</p>
					{:else if job.last?.run}<p><button class="underline-offset-4 hover:underline" onclick={() => (run = job.last!.run!)}>Last: {moment(job.last.at)}</button> {#if job.last.result === 'failed'}<Badge variant="destructive">Failed</Badge>{/if}</p>
					{:else}<p>Last: {job.last ? `${moment(job.last.at)}, ${results[job.last.result].toLowerCase()}` : 'never'}</p>{/if}
					<p>{!job.enabled ? 'Paused' : s.power.paused ? 'TurboClaw is stopped' : (job.next ? `Next: ${moment(job.next)}` : 'Never runs')}</p>
				</div>
				<div class="flex gap-2">
					<Button variant="outline" size="sm" disabled={job.running || s.power.paused} onclick={() => runNow(job)}>Run now</Button>
					<Button variant="outline" size="sm" onclick={() => edit(job)}>Edit</Button>
				</div>
			</li>
		{:else}
			<li class="text-muted-foreground py-4">No schedules yet.</li>
		{/each}
	</ul>
</Page>

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>{editing ? 'Edit schedule' : 'New schedule'}</Dialog.Title>
			<Dialog.Description>What should happen, and when?</Dialog.Description>
		</Dialog.Header>
		<Field.FieldGroup>
			<Field.Field><Field.FieldLabel for="job-name">Name</Field.FieldLabel><Input id="job-name" bind:value={draft.name} /></Field.Field>
			<Field.Field>
				<Field.FieldLabel for="job-every">When</Field.FieldLabel>
				<Pick id="job-every" bind:value={every} options={everyOptions} />
				{#if needsTime(every)}<Input aria-label="Time" type="time" bind:value={time} />
				{:else if every === 'Custom'}<Input aria-label="Cron schedule" class="font-mono" bind:value={custom} />{/if}
				{#if every !== 'Custom'}<Field.FieldDescription>Saved as <code>{cron}</code></Field.FieldDescription>{/if}
			</Field.Field>
			<Field.Field><Field.FieldLabel for="job-type">What to do</Field.FieldLabel><Pick id="job-type" bind:value={draft.type} options={[{ value: 'agent-message', label: 'Prompt agent' }, { value: 'command', label: 'Run a command' }, ...(draft.type === 'heartbeat' ? [{ value: 'heartbeat', label: 'Heartbeat' }] : [])]} /></Field.Field>
			{#if draft.type === 'command'}
				<Field.Field><Field.FieldLabel for="job-command">Command</Field.FieldLabel><Input id="job-command" class="font-mono" bind:value={draft.command} /></Field.Field>
			{:else}
				<Field.Field><Field.FieldLabel for="job-agent">Agent</Field.FieldLabel><Pick id="job-agent" bind:value={draft.agent} options={s.agents.map((a) => ({ value: a.id, label: a.name }))} /></Field.Field>
				{#if draft.type === 'agent-message'}<Field.Field><Field.FieldLabel for="job-message">Prompt for agent</Field.FieldLabel><Textarea id="job-message" class="min-h-32 resize-y" bind:value={draft.message} /></Field.Field>{/if}
				<Field.Field>
					<Field.FieldLabel for="job-reply">Send the answer to</Field.FieldLabel>
					<Pick id="job-reply" bind:value={() => draft.replyTo || 'none', (v) => (draft.replyTo = v === 'none' ? '' : v)} options={[{ value: 'none', label: 'Nobody, just keep it in Activity' }, ...[...new Set([...s.settings.users.map(String), draft.replyTo])].filter(Boolean).map((u) => ({ value: u, label: `Telegram user ${u}` }))]} />
					{#if draft.replyTo && !s.agents.find((a) => a.id === draft.agent)?.bot}<Field.FieldDescription class="text-destructive">{agentName(draft.agent)} has no Telegram bot, so this can’t be sent.</Field.FieldDescription>{/if}
				</Field.Field>
			{/if}
			<Field.Field>
				<Field.FieldLabel for="job-check">Only run if this check passes</Field.FieldLabel>
				<InputGroup.Root>
					<InputGroup.Input id="job-check" placeholder="Optional command" bind:value={() => draft.check, (v) => { draft.check = v; tested = null; }} />
					<InputGroup.Addon align="inline-end"><InputGroup.Button disabled={!draft.check.trim() || testing} onclick={test}>{testing ? 'Testing…' : 'Test'}</InputGroup.Button></InputGroup.Addon>
				</InputGroup.Root>
				{#if tested}<Field.FieldDescription class={['wrap-anywhere', tested.result === 'broken' && 'text-destructive']}>{{ pass: 'It passed, so it would run.', quiet: 'Nothing to do, so it wouldn’t run.', broken: 'The check isn’t working.' }[tested.result]}{#if tested.output} It said: {tested.output}{/if}</Field.FieldDescription>{/if}
			</Field.Field>
		</Field.FieldGroup>
		<Dialog.Footer>
			{#if editing}<Button variant="destructive" class="sm:mr-auto" onclick={() => (deleting = true)}>Delete</Button>{/if}
			<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
			<Button disabled={!ready || saving} onclick={save}>Save schedule</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
<Confirm bind:open={deleting} title="Delete this schedule?" text="It will stop running. Its past activity stays." action="Delete schedule" onconfirm={remove} />
<RunSheet bind:id={run} />
