<script lang="ts">
	import Page from '#lib/app/Page.svelte';
	import SharedMemoryForm from '#lib/app/SharedMemoryForm.svelte';
	import { api, live, type Memory } from '#lib/app/live.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const exists = $derived(live.state!.sharedMemory !== null);
	let times = $state(0);
	const memory = $derived.by(() => {
		void times;
		return exists ? api<Memory>('GET', 'memory') : null;
	});
</script>

{#if !memory}
	<Page title="Shared memory" about="There isn’t one yet. It’s made when an agent’s memory is set to shared."><span></span></Page>
{:else}
	{#await memory}
		<Page title="Shared memory"><p class="text-muted-foreground text-sm">Loading…</p></Page>
	{:then loaded}
		<SharedMemoryForm memory={loaded} reload={() => times++} />
	{:catch error}
		<Page title="Something went wrong" about={error.message}><Button class="w-fit" onclick={() => times++}>Try again</Button></Page>
	{/await}
{/if}
