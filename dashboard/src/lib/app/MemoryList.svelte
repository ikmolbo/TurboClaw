<script lang="ts">
	import Pick from '#lib/app/Pick.svelte';
	import { agentName, api, live, showError, url, type Memory, type MemoryPage, type MemoryTag } from '#lib/app/live.svelte.js';
	import { dayName } from '#lib/app/format.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';

	/** One agent's memories, or everyone's without an `agent`. */
	let { agent }: { agent?: string } = $props();
	const tags: Record<MemoryTag, string> = { preference: 'Preference', lesson: 'Lesson', decision: 'Decision', context: 'Background', bug: 'Problem', task: 'Task', note: 'Note' };
	let words = $state('');
	let kind = $state('all');
	let tag = $state('any');
	let who = $state('any');
	let count = $state(50);
	let page = $state<MemoryPage | null>(null);
	let asked = 0;

	async function load() {
		const mine = ++asked;
		const query = new URLSearchParams({ count: String(count), kind, words });
		if (tag !== 'any') query.set('tag', tag);
		if (agent || who !== 'any') query.set('agent', agent ?? who);
		try {
			const next = await api<MemoryPage>('GET', `memories?${query}`);
			if (mine === asked) page = next; // Otherwise a newer answer is on its way
		} catch (error) {
			if (mine === asked) showError(error);
		}
	}
	$effect(() => {
		void [agent, words, kind, tag, who, count];
		const timer = setTimeout(load, words ? 250 : 0);
		return () => clearTimeout(timer);
	});

	let draft = $state<{ id: number | null; agent: string; text: string; tag: MemoryTag; lasting: boolean; everyone: boolean; shared: boolean } | null>(null);
	let saving = $state(false);
	const change = (m: Memory) => (draft = { id: m.id, agent: m.agent, text: m.text, tag: m.tag, lasting: m.until === null, everyone: m.everyone, shared: m.shared });
	const blank = () => (draft = { id: null, agent: agent ?? live.state!.agents[0]?.id ?? '', text: '', tag: 'preference', lasting: true, everyone: false, shared: false });
	async function act(work: Promise<unknown>, message: string, undo?: () => void) {
		try {
			await work;
			toast.success(message, undo ? { duration: 8000, action: { label: 'Undo', onClick: undo } } : undefined);
			await load();
			return true;
		} catch (error) {
			showError(error);
			return false;
		}
	}
	async function save() {
		saving = true;
		const { id, shared, everyone, ...rest } = $state.snapshot(draft!);
		const body = { ...rest, ...(id !== null && shared && { everyone }) };
		if (await act(id === null ? api('POST', 'memories', body) : api('PUT', url('memories', String(id)), body), 'Memory saved')) draft = null;
		saving = false;
	}
	const restore = (id: number) => act(api('POST', url('memories', String(id), 'restore'), {}), 'Memory brought back');
	const remove = (id: number) => act(api('DELETE', url('memories', String(id))), 'Memory deleted', () => restore(id));
</script>

<div class="flex flex-col gap-4">
	<div class="flex flex-wrap items-center gap-2">
		<Input class="min-w-48 flex-1" type="search" aria-label="Search memories" placeholder="Search memories" bind:value={words} />
		{#if !agent}<Pick label="Whose" bind:value={who} options={[{ value: 'any', label: 'Every agent' }, ...live.state!.agents.map((a) => ({ value: a.id, label: a.name }))]} />{/if}
		<Pick label="Type" bind:value={tag} options={[{ value: 'any', label: 'Every type' }, ...Object.entries(tags).map(([value, label]) => ({ value, label }))]} />
		<Pick label="How long" bind:value={kind} options={[{ value: 'all', label: 'All in use' }, { value: 'lasting', label: 'Lasting' }, { value: 'short', label: 'Short-term' }, { value: 'removed', label: 'Removed' }]} />
		<Button variant="outline" onclick={blank}>Add memory</Button>
	</div>
	{#if !page}<p class="text-muted-foreground text-sm">Loading…</p>{:else}
		<ul class="flex flex-col divide-y border-y text-sm">
			{#each page.memories as m (m.id)}
				<li class="flex flex-wrap items-start gap-x-6 gap-y-2 py-3">
					<div class="min-w-48 flex-1">
						<p class="line-clamp-6 wrap-anywhere whitespace-pre-line">{m.text}</p>
						<p class="text-muted-foreground">{agent ? '' : `${agentName(m.agent)} · `}{tags[m.tag]} · {dayName(m.day)} {m.day.slice(0, 4)}{m.removed ? ` · ${m.why}` : m.until ? ` · Until ${dayName(m.until)}` : ''}</p>
						{#if m.shared && !m.removed}<p class="pt-1"><Badge variant="secondary">{m.everyone ? 'Given to everyone' : 'Shared'}</Badge></p>{/if}
					</div>
					<div class="flex gap-2">
						{#if m.removed}<Button variant="outline" size="sm" onclick={() => restore(m.id)}>Bring back</Button>
						{:else}
							{#if m.until}<Button variant="outline" size="sm" onclick={() => act(api('PUT', url('memories', String(m.id)), { lasting: true }), 'It will last')}>Keep</Button>{/if}
							<Button variant="outline" size="sm" onclick={() => change(m)}>Edit</Button>
							<Button variant="ghost" size="sm" onclick={() => remove(m.id)}>Delete</Button>
						{/if}
					</div>
				</li>
			{:else}<li class="text-muted-foreground py-3">{words || kind !== 'all' || tag !== 'any' || who !== 'any' ? 'Nothing found.' : 'Nothing remembered yet.'}</li>{/each}
		</ul>
		{#if page.hasMore}<Button class="w-fit" variant="outline" onclick={() => (count += 100)}>Show more</Button>{/if}
	{/if}
</div>

<Dialog.Root bind:open={() => draft !== null, (o) => { if (!o) draft = null; }}>
	<Dialog.Content class="max-h-[90svh] overflow-y-auto sm:max-w-xl">
		{#if draft}
			<Dialog.Header><Dialog.Title>{draft.id === null ? 'Add memory' : 'Edit memory'}</Dialog.Title><Dialog.Description>An agent is told about a change the next time it starts a new conversation.</Dialog.Description></Dialog.Header>
			<Field.FieldGroup>
				{#if draft.id === null && !agent}<Field.Field><Field.FieldLabel for="memory-agent">Agent</Field.FieldLabel><Pick id="memory-agent" bind:value={draft.agent} options={live.state!.agents.map((a) => ({ value: a.id, label: a.name }))} /></Field.Field>{/if}
				<Field.Field><Field.FieldLabel for="memory-text">What to remember</Field.FieldLabel><Textarea id="memory-text" class="min-h-32" bind:value={draft.text} /></Field.Field>
				<Field.Field><Field.FieldLabel for="memory-tag">Type</Field.FieldLabel><Pick id="memory-tag" bind:value={draft.tag} options={Object.entries(tags).map(([value, label]) => ({ value, label }))} /></Field.Field>
				<Field.Field orientation="horizontal"><Field.FieldContent><Field.FieldLabel for="memory-lasting">Lasting</Field.FieldLabel><Field.FieldDescription>Otherwise it goes after 30 days.</Field.FieldDescription></Field.FieldContent><Switch id="memory-lasting" bind:checked={draft.lasting} /></Field.Field>
				{#if draft.shared}<Field.Field orientation="horizontal"><Field.FieldContent><Field.FieldLabel for="memory-everyone">Give it to everyone</Field.FieldLabel><Field.FieldDescription>Every agent that uses the shared memory starts with it, instead of having to search.</Field.FieldDescription></Field.FieldContent><Switch id="memory-everyone" bind:checked={draft.everyone} /></Field.Field>{/if}
			</Field.FieldGroup>
			<Dialog.Footer><Button variant="outline" onclick={() => (draft = null)}>Cancel</Button><Button disabled={!draft.text.trim() || saving} onclick={save}>Save memory</Button></Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
