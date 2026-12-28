<script lang="ts">
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import { agentName, live } from '#lib/app/live.svelte.js';
	import { goalStatus, progress, when } from '#lib/app/format.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const s = $derived(live.state!);
</script>

<Page title="Goals" about="What your agents are working towards over days or weeks.">
	<ul class="flex flex-col divide-y border-y text-sm">
		{#each s.goals as g (g.id)}
			<li class="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
				<div class="min-w-48 flex-1">
					<p class="font-medium">{g.title}</p>
					<p class="text-muted-foreground">{agentName(g.agent)} · {g.status === 'active' ? progress(g) : goalStatus[g.status]}{g.wake && g.status === 'active' ? ` · ${when(g.wake)}` : ''}</p>
					{#each g.doing.slice(0, 3) as t (t.id)}<p class="pt-1 wrap-anywhere">{agentName(t.agent)} is on: {t.title}</p>{/each}
					{#if g.waiting.length && (g.status === 'active' || g.waiting.some((t) => t.single))}<p class="pt-1"><Badge variant="destructive">Needs an answer</Badge></p>{/if}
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

</Page>
