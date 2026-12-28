<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import AgentForm from '#lib/app/AgentForm.svelte';
	import Page from '#lib/app/Page.svelte';
	import { api, live, url, type AgentFile, type AgentFiles } from '#lib/app/live.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const id = $derived(page.params.id ?? '');
	const exists = $derived(id === 'new' || live.state!.agents.some((a) => a.id === id));
	let times = $state(0);
	// Kept here so saving, which loads the form again, stays on the same tab
	let tab = $state('basics');
	let file = $state<AgentFile>('instructions');
	$effect(() => {
		void id;
		tab = 'basics';
		file = 'instructions';
	});
	const files = $derived.by(() => {
		void times;
		return api<AgentFiles>('GET', id === 'new' ? 'new-agent' : url('agents', id, 'files'));
	});
</script>

{#if exists}
	{#await files}
		<Page title={live.state!.agents.find((a) => a.id === id)?.name ?? 'New agent'}><p class="text-muted-foreground text-sm">Loading…</p></Page>
	{:then loaded}
		<AgentForm agent={live.state!.agents.find((a) => a.id === id)} files={loaded} reload={() => times++} bind:tab bind:file />
	{:catch error}
		<Page title="Something went wrong" about={error.message}><Button class="w-fit" onclick={() => times++}>Try again</Button></Page>
	{/await}
{:else}
	<Page title="Agent not found" about="It may have been deleted."><Button class="w-fit" href={resolve('/agent')}>All agents</Button></Page>
{/if}
