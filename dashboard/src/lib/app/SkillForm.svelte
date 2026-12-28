<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import Confirm from '#lib/app/Confirm.svelte';
	import Unsaved from '#lib/app/Unsaved.svelte';
	import { api, change, live, names, url, type Saved, type Skill, type SkillFile } from '#lib/app/live.svelte.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { PlusSignIcon } from '@hugeicons/core-free-icons';

	/** `skill` is missing for a new one. */
	let { skill, files, reload }: { skill?: Skill; files: SkillFile[]; reload: () => void } = $props();
	const s = $derived(live.state!);
	const locked = $derived(skill?.builtIn ?? false);
	const users = $derived(s.skills.find((k) => k.name === skill?.name && k.folder === skill?.folder)?.usedBy ?? []);

	// The page remounts this form for each skill, so taking a copy once is right.
	/* svelte-ignore state_referenced_locally */
	let draft = $state($state.snapshot(files) as SkillFile[]);
	let removed = $state<string[]>([]);
	let name = $state('');
	let folder = $state(live.state!.folders.find((f) => f.kind !== 'builtIn' && !f.missing)?.path ?? '');
	let at = $state('SKILL.md');
	let deleting = $state(false);
	let dropping = $state(false);
	let adding = $state(false);
	let addName = $state('');
	let saving = $state(false);
	let done = $state(false);
	const edited = $derived(draft.filter((f) => f.text !== null && files.find((o) => o.path === f.path)?.text !== f.text));
	const changed = $derived(!done && (edited.length > 0 || removed.length > 0 || name !== ''));
	const taken = $derived(!skill && s.skills.some((k) => k.name === name));
	const current = $derived(draft.find((f) => f.path === at) ?? draft[0]);
	const badName = $derived(!addName.trim() || draft.some((f) => f.path === addName.trim()));

	async function save() {
		saving = true;
		const result = skill
			? await change(api<Saved>('PUT', url('skills', skill.name), { folder: skill.folder, files: $state.snapshot(edited), removed: $state.snapshot(removed) }), users.length ? `Saved for ${names(users)}` : 'Skill saved', reload)
			: await change(api<Saved>('POST', 'skills', { name, folder, text: draft[0].text!.replace(/^name:.*$/m, `name: ${name}`) }), 'Skill created. Tick it on an agent to use it', () => goto(resolve('/skills')));
		saving = false;
		if (!result) return;
		done = true;
		if (skill) reload();
		else goto(resolve('/skills/[id]', { id: name }));
	}
	async function remove() {
		if (!(await change(api<Saved>('DELETE', `${url('skills', skill!.name)}?folder=${encodeURIComponent(skill!.folder)}`), 'Skill deleted'))) return;
		done = true;
		goto(resolve('/skills'));
	}
	function addFile() {
		const path = addName.trim();
		// A file deleted a moment ago and added again is an edit of the same file
		const old = files.find((f) => f.path === path);
		removed = removed.filter((p) => p !== path);
		draft.push({ path, text: '', hash: old?.hash ?? '' });
		at = path;
		adding = false;
	}
	function dropFile() {
		if (files.some((f) => f.path === at)) removed = [...removed, at];
		draft = draft.filter((f) => f.path !== at);
		at = 'SKILL.md';
	}
</script>

<Unsaved {changed} />
<Page title={skill?.name ?? 'New skill'} about={!skill ? 'Any agent can use it once you tick it.' : skill.hidden ? `Not used: another skill has the same name · ${skill.folder}` : `${users.length ? `Used by ${names(users)}` : 'Not used'}${skill.folder ? ` · ${skill.folder}` : ''}`}>
	{#snippet actions()}
		{#if skill && !locked}<Button variant="destructive" onclick={() => (deleting = true)}>Delete</Button>{/if}
		{#if !locked}<Button disabled={(skill ? !changed : !name || taken) || saving} onclick={save}>{skill ? 'Save changes' : 'Create skill'}</Button>{/if}
	{/snippet}
	{#if !skill}
		<Field.FieldGroup class="max-w-xl">
			<Field.Field data-invalid={taken || undefined}>
				<Field.FieldLabel for="skill-name">Name</Field.FieldLabel>
				<Input id="skill-name" placeholder="invoice-reminders" aria-invalid={taken || undefined} bind:value={() => name, (v) => (name = v.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-/, ''))} />
				{#if taken}<Field.FieldDescription>There’s already a skill with this name.</Field.FieldDescription>{/if}
			</Field.Field>
			<Field.Field><Field.FieldLabel for="skill-folder">Save in</Field.FieldLabel><Pick id="skill-folder" bind:value={folder} options={s.folders.filter((f) => f.kind !== 'builtIn' && !f.missing).map((f) => f.path)} /></Field.Field>
		</Field.FieldGroup>
	{/if}
	{#if locked}<p class="text-muted-foreground text-sm">This skill comes with TurboClaw, so it can’t be edited here.</p>{/if}
	<div class="flex flex-col gap-4">
		{#if skill}
			<div class="flex flex-wrap items-center gap-2" role="group" aria-label="File">
				{#each draft as f (f.path)}<Button size="sm" variant={current.path === f.path ? 'secondary' : 'ghost'} aria-pressed={current.path === f.path} onclick={() => (at = f.path)}>{f.path}</Button>{/each}
				{#if !locked}<Button size="sm" variant="outline" onclick={() => { addName = ''; adding = true; }}><HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} data-icon="inline-start" />Add file</Button>{/if}
			</div>
		{/if}
		{#if current.text === null}
			<p class="text-muted-foreground text-sm">This file isn’t text, or is too big to edit here.</p>
		{:else}
			<Textarea class="min-h-[28rem] font-mono" aria-label={current.path} spellcheck={false} readonly={locked} bind:value={() => current.text ?? '', (v) => (current.text = v)} />
		{/if}
		{#if skill && !locked && current.path !== 'SKILL.md'}<Button class="w-fit" size="sm" variant="ghost" onclick={() => (dropping = true)}>Delete {current.path}</Button>{/if}
	</div>
</Page>

<Confirm bind:open={deleting} title="Delete {skill?.name}?" text={users.length ? `${names(users)} will lose this skill.` : 'No agents are using it.'} action="Delete skill" onconfirm={remove} />
<Confirm bind:open={dropping} title="Delete {current.path}?" text="It goes when you save the skill." action="Delete file" onconfirm={dropFile} />
<Dialog.Root bind:open={adding}>
	<Dialog.Content>
		<Dialog.Header><Dialog.Title>Add a file</Dialog.Title><Dialog.Description>Mention it in SKILL.md so agents know to read it.</Dialog.Description></Dialog.Header>
		<form id="add-file" onsubmit={(e) => { e.preventDefault(); if (!badName) addFile(); }}><Input aria-label="File name" placeholder="examples.md" bind:value={addName} /></form>
		<Dialog.Footer><Button variant="outline" onclick={() => (adding = false)}>Cancel</Button><Button type="submit" form="add-file" disabled={badName}>Add file</Button></Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
