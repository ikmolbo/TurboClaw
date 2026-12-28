<script lang="ts">
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import RunSheet from '#lib/app/RunSheet.svelte';
	import { agentName, api, live, showError, type ActivityPage } from '#lib/app/live.svelte.js';
	import { clock, day, length, tokens } from '#lib/app/format.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';

	const s = $derived(live.state!);
	let run = $state('');
	let agent = $state('all');
	let source = $state('all');
	let failed = $state(false);
	let count = $state(60);
	let shown = $state<ActivityPage | null>(null);
	const newest = $derived(s.activity);

	let asked = 0;
	$effect(() => {
		void newest;
		const query = new URLSearchParams({ count: String(count) });
		if (agent !== 'all') query.set('agent', agent);
		if (source !== 'all') query.set('source', source);
		if (failed) query.set('failed', '1');
		const mine = ++asked;
		api<ActivityPage>('GET', `activity?${query}`).then((p) => { if (mine === asked) shown = p; }, showError);
	});
	type Entry = ActivityPage['entries'][number];
	const at = (e: Entry) => (e.kind === 'run' ? e.startedAt : e.to);
	const days = $derived.by(() => {
		const groups: { name: string; entries: Entry[] }[] = [];
		for (const e of shown?.entries ?? []) {
			const name = day(at(e));
			if (groups.at(-1)?.name === name) groups.at(-1)!.entries.push(e);
			else groups.push({ name, entries: [e] });
		}
		return groups;
	});
	const from = (e: Entry) => e.jobName ?? (e.kind === 'run' ? { message: 'Telegram', heartbeat: 'Heartbeat', job: 'Schedule', other: 'Command line' }[e.source] : '');
</script>

<Page title="Activity" about="Everything your agents have done, newest first.">
	<div class="flex flex-wrap items-center gap-3">
		<Pick label="Agent" bind:value={agent} options={[{ value: 'all', label: 'All agents' }, ...s.agents.map((a) => ({ value: a.id, label: a.name }))]} />
		<Pick label="Started by" bind:value={source} options={[{ value: 'all', label: 'Everything' }, { value: 'message', label: 'Messages only' }, ...s.jobs.map((j) => ({ value: j.id, label: j.name }))]} />
		<div class="flex items-center gap-2"><Switch id="failed" bind:checked={failed} /><Label for="failed">Failed only</Label></div>
	</div>
	{#each days as d (d.name)}
		<section class="flex flex-col gap-3">
			<h2 class="text-sm font-medium">{d.name}</h2>
			<ul class="flex flex-col divide-y border-y text-sm">
				{#each d.entries as e (e.id)}
					<li>
						{#if e.kind === 'checks'}
							<div class="text-muted-foreground flex items-center gap-x-4 py-3">
								<span class="w-12 shrink-0 sm:w-24">{clock(e.to)}</span>
								<span class="min-w-0 flex-1 wrap-anywhere">{e.jobName}: {e.count === 1 ? '1 check' : `${e.count} checks since ${clock(e.from)}`}, {e.result === 'quiet' ? 'nothing to do' : `not working: ${e.error}`}</span>
								{#if e.result === 'broken'}<Badge variant="destructive">Failed</Badge>{/if}
							</div>
						{:else}
							<button class="hover:bg-muted flex w-full items-center gap-x-4 py-3 text-left" onclick={() => (run = e.id)}>
								<span class="text-muted-foreground w-12 shrink-0 sm:w-24">{clock(e.startedAt)}</span>
								<span class="min-w-0 flex-1"><span class="block truncate">{e.title}</span><span class="text-muted-foreground block text-xs">{agentName(e.agentId)} · {from(e)}</span></span>
								{#if e.status !== 'ok'}<Badge variant={e.status === 'failed' ? 'destructive' : 'outline'}>{e.status === 'failed' ? 'Failed' : 'Stopped'}</Badge>{/if}
								<span class="text-muted-foreground hidden shrink-0 text-end sm:block">{length(e.endedAt - e.startedAt)}{#if e.tokens}<span class="block text-xs">{tokens(e.tokens)}</span>{/if}</span>
							</button>
						{/if}
					</li>
				{/each}
			</ul>
		</section>
	{:else}
		{@const filtered = agent !== 'all' || source !== 'all' || failed}
		{#if shown}<Empty.Root><Empty.Header><Empty.Title>{filtered ? 'Nothing matches' : 'Nothing yet'}</Empty.Title><Empty.Description>{filtered ? 'Try a different agent or schedule.' : 'Runs show up here as agents work.'}</Empty.Description></Empty.Header></Empty.Root>
		{:else}<p class="text-muted-foreground text-sm">Loading…</p>{/if}
	{/each}
	{#if shown?.more}<Button class="w-fit" variant="outline" onclick={() => (count += 60)}>Show more</Button>{/if}
</Page>
<RunSheet bind:id={run} />
