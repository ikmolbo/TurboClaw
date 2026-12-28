<script lang="ts">
	import MemoryView from '#lib/app/MemoryView.svelte';
	import Page from '#lib/app/Page.svelte';
	import Unsaved from '#lib/app/Unsaved.svelte';
	import { api, change, live, names, type Memory, type Saved } from '#lib/app/live.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';

	let { memory, reload }: { memory: Memory; reload: () => void } = $props();
	// The page remounts this form after saving, so taking a copy once is right.
	/* svelte-ignore state_referenced_locally */
	let text = $state(memory.file.text);
	let saving = $state(false);
	let done = $state(false);
	const changed = $derived(!done && text !== memory.file.text);
	const shared = $derived(live.state!.sharedMemory);

	async function save() {
		saving = true;
		const result = await change(api<Saved>('PUT', 'memory', { text, hash: memory.file.hash }), 'Shared memory saved', reload);
		saving = false;
		if (!result) return;
		done = true;
		reload();
	}
</script>

<Unsaved {changed} />
<Page title="Shared memory" about="{shared?.usedBy.length ? `Used by ${names(shared.usedBy)}` : 'No agent uses it at the moment'} · {shared?.folder}">
	{#snippet actions()}<Button disabled={!changed || saving} onclick={save}>Save changes</Button>{/snippet}
	<MemoryView logs={memory.logs} bind:text />
</Page>
