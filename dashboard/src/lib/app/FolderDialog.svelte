<script lang="ts">
	import { api, type FolderListing } from '#lib/app/live.svelte.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { CornerLeftUpIcon, Folder01Icon } from '@hugeicons/core-free-icons';

	let { open = $bindable(false), title, start = '~', taken = [], skills = false, action, onchoose }: {
		open: boolean; title: string; start?: string; taken?: string[]; skills?: boolean; action: string; onchoose: (path: string) => void;
	} = $props();
	let here = $state<FolderListing | null>(null);
	let problem = $state('');
	const crumbs = $derived((here?.path ?? '~').split('/').map((name, i, all) => ({ name: name === '~' ? 'Home' : name, path: all.slice(0, i + 1).join('/') })));
	const already = $derived(here !== null && taken.includes(here.path));

	async function show(path: string) {
		try {
			here = await api<FolderListing>('GET', `folders?path=${encodeURIComponent(path)}`);
			problem = '';
		} catch (error) {
			problem = (error as Error).message;
			if (!here && path !== '~') show('~');
		}
	}
	$effect(() => { if (open) { here = null; show(start); } });
	const count = (n: number) => `${n} skill${n === 1 ? '' : 's'}`;
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header><Dialog.Title>{title}</Dialog.Title><Dialog.Description>These are folders on the machine running TurboClaw, not on this device.</Dialog.Description></Dialog.Header>
		<nav class="flex flex-wrap items-center gap-1 text-sm" aria-label="Current folder">
			{#each crumbs as c, i (c.path)}{#if i}<span class="text-muted-foreground">/</span>{/if}<Button variant="ghost" size="sm" onclick={() => show(c.path)}>{c.name}</Button>{/each}
		</nav>
		<ul class="h-64 divide-y overflow-y-auto border text-sm">
			{#if crumbs.length > 1}<li><button class="hover:bg-muted flex w-full items-center gap-3 p-3 text-left" onclick={() => show(crumbs.at(-2)!.path)}><HugeiconsIcon icon={CornerLeftUpIcon} strokeWidth={2} class="size-4" />Up one folder</button></li>{/if}
			{#each here?.folders ?? [] as f (f.name)}
				<li><button class="hover:bg-muted flex w-full items-center gap-3 p-3 text-left" onclick={() => show(`${here!.path}/${f.name}`)}><HugeiconsIcon icon={Folder01Icon} strokeWidth={2} class="size-4 shrink-0" /><span class="min-w-0 flex-1 truncate">{f.name}</span>{#if skills && f.skills}<span class="text-muted-foreground">{count(f.skills)}</span>{/if}</button></li>
			{:else}
				<li class="text-muted-foreground p-3">{here ? 'No folders inside this one.' : 'Loading…'}</li>
			{/each}
		</ul>
		{#if problem}<p class="text-destructive text-sm">{problem}</p>
		{:else if already}<p class="text-muted-foreground text-sm">This folder is already added.</p>
		{:else if skills && here}<p class="text-muted-foreground text-sm">{here.skills ? `${count(here.skills)} found here.` : 'No skills here yet.'}</p>{/if}
		<Dialog.Footer><Button variant="outline" onclick={() => (open = false)}>Cancel</Button><Button disabled={!here || already} onclick={() => { open = false; onchoose(here!.path); }}>{action}</Button></Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
