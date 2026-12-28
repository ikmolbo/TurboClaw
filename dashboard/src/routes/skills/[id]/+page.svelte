<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import SkillForm from '#lib/app/SkillForm.svelte';
	import { api, live, url, type SkillFile } from '#lib/app/live.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const id = $derived(page.params.id ?? '');
	/** Only there for a skill hidden behind another with the same name. */
	const inFolder = $derived(page.url.searchParams.get('in'));
	const isNew = $derived(id === 'new');
	const find = () => live.state!.skills.find((s) => s.name === id && (inFolder === null ? !s.hidden : s.folder === inFolder));
	const exists = $derived(isNew || find() !== undefined);
	let times = $state(0);
	const blank: SkillFile[] = [{ path: 'SKILL.md', text: '---\nname: \ndescription: When to use this skill\n---\n\n# What to do\n\n', hash: '' }];
	const files = $derived.by(async () => {
		void times;
		if (isNew) return blank;
		return (await api<{ files: SkillFile[] }>('GET', `${url('skills', id)}${inFolder === null ? '' : `?folder=${encodeURIComponent(inFolder)}`}`)).files;
	});
</script>

{#if exists}
	{#await files}
		<Page title={isNew ? 'New skill' : id}><p class="text-muted-foreground text-sm">Loading…</p></Page>
	{:then loaded}
		<SkillForm skill={isNew ? undefined : find()} files={loaded} reload={() => times++} />
	{:catch error}
		<Page title="Something went wrong" about={error.message}><Button class="w-fit" onclick={() => times++}>Try again</Button></Page>
	{/await}
{:else}
	<Page title="Skill not found" about="It may have been deleted."><Button class="w-fit" href={resolve('/skills')}>All skills</Button></Page>
{/if}
