<script lang="ts">
	import type { Snippet } from 'svelte';
	let { title, about, actions, children }: { title: string; about?: string; actions?: Snippet; children: Snippet } = $props();
</script>

<svelte:head><title>{title} · TurboClaw</title></svelte:head>
<div class="flex w-full flex-1 flex-col gap-4 p-4">
	<header class="flex flex-wrap items-center justify-between gap-4">
		<div class="flex flex-col gap-1">
			<h1 class="text-2xl font-semibold tracking-tight">{title}</h1>
			{#if about}<p class="text-muted-foreground text-sm">{about}</p>{/if}
		</div>
		{#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
	</header>
	{@render children()}
</div>
