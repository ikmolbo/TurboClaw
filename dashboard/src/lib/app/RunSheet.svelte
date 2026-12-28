<script lang="ts">
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { agentName, api, showError, url, type Run } from '#lib/app/live.svelte.js';
	import { length, moment, tokens } from '#lib/app/format.js';
	/** The id of the run to show, or empty. */
	let { id = $bindable('') }: { id: string } = $props();

	let run = $state<Run | null>(null);
	$effect(() => {
		const wanted = id;
		run = null;
		if (!wanted) return;
		api<Run>('GET', url('activity', wanted)).then(
			(r) => { if (id === wanted) run = r; },
			(error) => { showError(error); id = ''; }
		);
	});
	const from = $derived(!run ? '' : run.source === 'job' ? (run.jobName ?? 'Schedule') : { message: 'Message on Telegram', heartbeat: 'Heartbeat', other: 'Sent from the command line' }[run.source]);
	const used = $derived(run?.usage ? run.usage.input + run.usage.output + run.usage.cacheWrite : 0);
</script>

<Sheet.Root bind:open={() => id !== '', (o) => { if (!o) id = ''; }}>
	<Sheet.Content class="w-full overflow-y-auto sm:max-w-lg">
		<Sheet.Header>
			<Sheet.Title>{run ? agentName(run.agentId) : 'Loading…'}</Sheet.Title>
			<Sheet.Description>{#if run}{[moment(run.startedAt), run.endedAt ? length(run.endedAt - run.startedAt) : 'still working', used ? tokens(used) : ''].filter(Boolean).join(' · ')}{/if}</Sheet.Description>
		</Sheet.Header>
		{#if run}
			<div class="flex flex-col gap-6 px-6 pb-6 text-sm">
				<div class="flex flex-wrap gap-2">
					<Badge variant={run.status === 'failed' ? 'destructive' : 'secondary'}>{!run.endedAt ? 'Working' : { ok: 'Finished', failed: 'Failed', stopped: 'Stopped' }[run.status]}</Badge>
					<Badge variant="outline">{from}</Badge>
				</div>
				{#if run.error}<section class="flex flex-col gap-2"><h3 class="font-medium">What went wrong</h3><p class="text-destructive wrap-anywhere whitespace-pre-wrap">{run.error}</p></section>{/if}
				{#if run.reply && run.reply !== run.error}<section class="flex flex-col gap-2"><h3 class="font-medium">Final reply</h3><p class="bg-muted wrap-anywhere p-3 whitespace-pre-wrap">{run.reply}</p></section>{/if}
				{#if run.steps.length}
					<section class="flex flex-col gap-2">
						<h3 class="font-medium">Steps</h3>
						<ol class="flex list-decimal flex-col gap-2 pl-5">{#each run.steps as step, i (i)}<li class="text-muted-foreground wrap-anywhere">{step}</li>{/each}</ol>
					</section>
				{/if}
				<section class="flex flex-col gap-2"><h3 class="font-medium">Request</h3><p class="text-muted-foreground wrap-anywhere whitespace-pre-wrap">{run.request}</p></section>
			</div>
		{/if}
	</Sheet.Content>
</Sheet.Root>
