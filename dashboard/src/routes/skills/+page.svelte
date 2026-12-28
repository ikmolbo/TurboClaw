<script lang="ts">
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import Confirm from '#lib/app/Confirm.svelte';
	import FolderDialog from '#lib/app/FolderDialog.svelte';
	import { api, change, live, names, url, type Saved, type Skill } from '#lib/app/live.svelte.js';
	import { moment } from '#lib/app/format.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { Delete02Icon, FolderAddIcon, PlusSignIcon } from '@hugeicons/core-free-icons';

	const s = $derived(live.state!);
	let find = $state('');
	let adding = $state(false);
	let removing = $state('');
	let deleting = $state<Skill | null>(null);
	let choices = $state<Record<string, string>>({});
	const matches = $derived(s.skills.filter((k) => `${k.name} ${k.about}`.toLowerCase().includes(find.toLowerCase())));
	const differ = $derived(s.copies.filter((c) => c.options.length > 1));
	const losing = $derived([...new Set(s.skills.filter((k) => k.folder === removing).flatMap((k) => k.usedBy))]);
	const title = { default: 'Your skills', added: '', builtIn: 'Built in' };

	const share = () => change(api<Saved & { moved: number; left: number }>('POST', 'share-skills', { choices: $state.snapshot(choices) }), 'Skills shared');
	const remove = (k: Skill) => change(api<Saved>('DELETE', `${url('skills', k.name)}?folder=${encodeURIComponent(k.folder)}`), `${k.name} deleted`);
	const removeFolder = (folder: string) => change(api<Saved>('DELETE', `skill-folders?path=${encodeURIComponent(folder)}`), 'Folder removed from the list. Its files are still there');
</script>

<Page title="Skills" about="One shared copy of each. An edit reaches every agent that uses it.">
	{#snippet actions()}
		<Button variant="outline" onclick={() => (adding = true)}><HugeiconsIcon icon={FolderAddIcon} strokeWidth={2} data-icon="inline-start" />Add folder</Button>
		<Button href={resolve('/skills/[id]', { id: 'new' })}><HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} data-icon="inline-start" />New skill</Button>
	{/snippet}
	{#if s.copies.length}
		<Card.Root>
			<Card.Header>
				<Card.Title>{s.copies.length} skill{s.copies.length === 1 ? ' isn’t' : 's aren’t'} shared yet</Card.Title>
				<Card.Description>These are separate copies in agents’ own folders. Sharing moves them here, and the agents keep using them.</Card.Description>
				<Card.Action><Button size="sm" disabled={differ.some((c) => !choices[c.name]) && differ.length === s.copies.length} onclick={share}>Share them</Button></Card.Action>
			</Card.Header>
			<Card.Content>
				<ul class="flex flex-col divide-y text-sm">
					{#each s.copies as c (c.name)}
						<li class="flex flex-wrap items-center gap-x-6 gap-y-2 py-2">
							<span class="min-w-48 flex-1">{c.name}<span class="text-muted-foreground block">{names(c.agents)}</span></span>
							{#if c.options.length > 1}<Pick label="Which copy of {c.name} to keep" bind:value={() => choices[c.name] ?? 'ask', (v) => (choices[c.name] = v)} options={[{ value: 'ask', label: 'They differ: choose one' }, ...c.options.map((o) => ({ value: o.value, label: `${o.label}, ${moment(o.changed)}` }))]} />{/if}
						</li>
					{/each}
				</ul>
			</Card.Content>
		</Card.Root>
	{/if}
	<Input class="max-w-sm" type="search" placeholder="Find a skill" aria-label="Find a skill" bind:value={find} />
	{#each s.folders as folder (folder.kind + folder.path)}
		<section class="flex flex-col gap-3">
			<div class="flex items-center justify-between gap-4">
				<h2 class="flex min-w-0 items-center gap-2 text-sm font-medium">{title[folder.kind]}{#if folder.path}<span class={['truncate font-mono', folder.kind === 'default' && 'text-muted-foreground font-normal']}>{folder.path}</span>{/if}</h2>
				{#if folder.kind === 'added'}<Button variant="ghost" size="sm" onclick={() => (removing = folder.path)}>Remove</Button>{/if}
			</div>
			<ul class="flex flex-col divide-y border-y text-sm">
				{#each matches.filter((k) => k.folder === folder.path) as k (k.name)}
					<li class="flex items-center gap-2">
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
						<a class="hover:bg-muted flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-1 py-3" href="{resolve('/skills/[id]', { id: k.name })}{k.hidden ? `?in=${encodeURIComponent(k.folder)}` : ''}">
							<span class="min-w-56 flex-1"><span class="flex items-center gap-2 font-medium">{k.name}{#if k.hidden}<Badge variant="outline">Same name as another</Badge>{/if}</span><span class="text-muted-foreground line-clamp-2">{k.about}</span></span>
							<span class="text-muted-foreground">{k.hidden ? 'Can’t be used' : k.usedBy.length ? `Used by ${names(k.usedBy)}` : 'Not used'}</span>
						</a>
						{#if !k.builtIn}<Button variant="ghost" size="icon" aria-label="Delete {k.name}" onclick={() => (deleting = k)}><HugeiconsIcon icon={Delete02Icon} strokeWidth={2} /></Button>{/if}
					</li>
				{:else}
					<li class="text-muted-foreground py-3">{folder.missing ? 'This folder can’t be found.' : find ? 'No matches in this folder.' : 'No skills in this folder yet.'}</li>
				{/each}
			</ul>
		</section>
	{/each}
</Page>
<FolderDialog bind:open={adding} title="Add a skills folder" action="Add this folder" skills taken={s.folders.map((f) => f.path)} onchoose={(path) => change(api<Saved>('POST', 'skill-folders', { path }), 'Folder added')} />
<Confirm bind:open={() => removing !== '', (o) => { if (!o) removing = ''; }} title="Remove this folder?" text="{losing.length ? `${names(losing)} will lose the skills in it. ` : ''}The files stay where they are." action="Remove folder" onconfirm={() => removeFolder(removing)} />
<Confirm bind:open={() => deleting !== null, (o) => { if (!o) deleting = null; }} title="Delete {deleting?.name}?" text={deleting?.usedBy.length ? `${names(deleting.usedBy)} will lose this skill.` : 'No agents are using it.'} action="Delete skill" onconfirm={() => remove(deleting!)} />
