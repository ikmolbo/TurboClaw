<script lang="ts">
	import Pick from '#lib/app/Pick.svelte';
	import { api } from '#lib/app/live.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';

	/** Long-term memory, which can be edited, and the daily logs, which can only be read. No `agent` means the shared memory. */
	let { agent, logs, text = $bindable() }: { agent?: string; logs: string[]; text: string } = $props();
	const query = (more: Record<string, string> = {}) => new URLSearchParams({ ...(agent && { agent }), ...more });
	const label = (log: string) => log.replace(/^.*\//, '').replace(/\.md$/, '') + (log.startsWith('archive/') ? ' (archived)' : '');
	let at = $state('');
	let times = $state(0);
	const log = $derived.by(() => {
		void times;
		return at ? api<{ text: string }>('GET', `memory-log?${query({ path: at })}`) : null;
	});
</script>

<div class="flex flex-col gap-4">
	<div class="max-w-xs"><Pick label="Memory to show" bind:value={at} options={[{ value: '', label: 'Long-term memory' }, ...logs.map((l) => ({ value: l, label: label(l) }))]} /></div>
	{#if !log}
		<Textarea class="min-h-96 font-mono" aria-label="Long-term memory" spellcheck={false} bind:value={text} />
	{:else}
		{#await log}
			<p class="text-muted-foreground text-sm">Loading…</p>
		{:then { text }}
			<Textarea class="min-h-96 font-mono" aria-label="Log for {label(at)}" readonly value={text} />
		{:catch error}
			<p class="text-destructive text-sm">{error.message}</p>
			<Button class="w-fit" variant="outline" size="sm" onclick={() => times++}>Try again</Button>
		{/await}
	{/if}
</div>
