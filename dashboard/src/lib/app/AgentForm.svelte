<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import Confirm from '#lib/app/Confirm.svelte';
	import MemoryList from '#lib/app/MemoryList.svelte';
	import FolderDialog from '#lib/app/FolderDialog.svelte';
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import PickMany from '#lib/app/PickMany.svelte';
	import Unsaved from '#lib/app/Unsaved.svelte';
	import { api, change, live, refresh, showError, url, type Agent, type AgentFile, type AgentFiles, type Models, type Saved } from '#lib/app/live.svelte.js';
	import { tokens } from '#lib/app/format.js';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as InputGroup from '#lib/components/ui/input-group/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';

	/** `agent` is missing for a new one. */
	let { agent, files, reload, tab = $bindable('basics'), file = $bindable('instructions') }: { agent?: Agent; files: AgentFiles; reload: () => void; tab?: string; file?: AgentFile } = $props();
	const s = $derived(live.state!);
	const now = $derived(s.agents.find((a) => a.id === agent?.id));

	// The page remounts this form for each agent, so taking a copy once is right.
	/* svelte-ignore state_referenced_locally */
	const firstProvider = s.settings.providers.find((p) => p.name === (agent?.provider ?? 'anthropic')) ?? s.settings.providers[0];
	/* svelte-ignore state_referenced_locally */
	const start = {
		name: agent?.name ?? '', about: agent?.about ?? '', provider: agent?.provider ?? firstProvider?.name ?? '',
		model: agent?.model ?? (firstProvider && firstProvider.harness !== 'claude' ? '' : s.settings.defaultModel), folder: agent?.folder ?? '', extraFolders: (agent?.extraFolders ?? []).map(({ path, about }) => ({ path, about })), memory: agent?.memory ?? 'own', important: agent?.important ?? false,
		skills: agent?.skills ?? [], mcp: agent?.mcp ?? [], heartbeat: String(agent?.heartbeat ?? 0),
		texts: { instructions: files.instructions.text, role: files.role.text, heartbeat: files.heartbeat.text }
	};
	let draft = $state($state.snapshot(start));
	let saving = $state(false);
	let token = $state('');
	let connecting = $state(false);
	let deleting = $state(false);
	let disconnecting = $state(false);
	let choosing = $state(false);
	let addingFolder = $state(false);
	let folderToo = $state(false);
	const plain = (d: typeof draft) => JSON.stringify({ ...d, skills: [...d.skills].sort(), mcp: [...d.mcp].sort() });
	const original = plain(start as typeof draft);
	let done = $state(false);
	const changed = $derived(!done && plain(draft) !== original);

	// Each provider has its own models. Claude's are known; the others are asked for
	const harness = $derived(s.settings.providers.find((p) => p.name === draft.provider)?.harness ?? 'claude');
	const title = $derived(harness === 'codex' ? 'Codex' : 'OpenCode');
	let listed = $state<Models>({ models: [] });
	let loading = $state(false);
	const models = $derived(harness === 'claude' ? s.models : listed.models);
	$effect(() => {
		if (harness === 'claude') return;
		const provider = draft.provider;
		let timer: ReturnType<typeof setTimeout>;
		let left = false;
		listed = { models: [] };
		const ask = async () => {
			loading = true;
			const result = await api<Models>('GET', `models?provider=${encodeURIComponent(provider)}`).catch((error: Error): Models => ({ models: [], error: error.message }));
			if (left) return;
			listed = result;
			loading = result.installing === true;
			if (result.installing) timer = setTimeout(ask, 3000);
			else if (!draft.model) draft.model = result.models[0] ?? '';
		};
		ask();
		return () => {
			left = true;
			clearTimeout(timer);
		};
	});
	function chooseProvider(name: string) {
		draft.provider = name;
		const now = s.settings.providers.find((p) => p.name === name)?.harness;
		// Its old model if it's going back, or else the new provider's first, once they are known
		if (name === start.provider) draft.model = start.model;
		else draft.model = now === 'claude' ? (s.models.includes(s.settings.defaultModel) ? s.settings.defaultModel : (s.models[0] ?? ''))  : '';
	}
	const beats = $derived.by(() => {
		const known = [{ value: '0', label: 'Off' }, { value: '3600', label: 'Every hour' }, { value: '10800', label: 'Every 3 hours' }, { value: '21600', label: 'Every 6 hours' }, { value: '43200', label: 'Every 12 hours' }];
		return known.some((k) => k.value === draft.heartbeat) ? known : [...known, { value: draft.heartbeat, label: `Every ${Math.round(Number(draft.heartbeat) / 60)} minutes` }];
	});
	const skills = $derived([
		...s.skills.filter((k) => !k.hidden).map((k) => ({
			id: k.name, about: k.about,
			locked: k.builtIn || now?.ownSkills.includes(k.name),
			note: now?.ownSkills.includes(k.name) ? 'Uses a separate copy in its own folder. You can share it from Skills.' : undefined
		})),
		...(now?.ownSkills ?? []).filter((name) => !s.skills.some((k) => k.name === name)).map((name) => ({ id: name, about: 'Only in this agent’s folder.', locked: true, note: 'You can share it from Skills.' }))
	]);

	async function save() {
		saving = true;
		const { texts, heartbeat, ...rest } = $state.snapshot(draft);
		const edited = (Object.keys(texts) as AgentFile[]).filter((f) => texts[f] !== files[f].text);
		const body = { ...rest, heartbeat: Number(heartbeat), files: Object.fromEntries(edited.map((f) => [f, { text: texts[f], hash: files[f].hash }])) };
		const result = agent
			? await change(api<Saved>('PUT', url('agents', agent.id), body), `Saved ${rest.name}`, reload)
			: await change(api<Saved>('POST', 'agents', body), `${rest.name} created`, () => goto(resolve('/agent')));
		saving = false;
		if (!result) return;
		done = true;
		if (agent) reload();
		else goto(resolve('/[id]', { id: result.id! }));
	}
	async function duplicate() {
		const result = await change(api<Saved>('POST', url('agents', agent!.id, 'duplicate'), {}), `${agent!.name} copy created`, () => goto(resolve('/agent')));
		if (result) goto(resolve('/[id]', { id: result.id! }));
	}
	async function remove() {
		const result = await change(api<Saved>('DELETE', `${url('agents', agent!.id)}${folderToo ? '?folder=1' : ''}`), `${agent!.name} deleted${folderToo ? '' : '. Its folder was kept'}`);
		if (!result) return;
		done = true;
		goto(resolve('/agent'));
	}
	async function connect() {
		connecting = true;
		try {
			const { username } = await api<{ username: string }>('PUT', url('agents', agent!.id, 'bot'), { token });
			token = '';
			toast.success(`Connected to @${username}`);
			await refresh();
		} catch (error) {
			showError(error);
		}
		connecting = false;
	}
	async function test() {
		try {
			await api('POST', url('agents', agent!.id, 'test-message'), {});
			toast.success('Test message sent');
		} catch (error) {
			showError(error);
		}
	}
</script>

<Unsaved {changed} />
<Page title={agent ? (now?.name ?? agent.name) : 'New agent'} about={agent ? `${agent.folder} · ${tokens(now?.tokens ?? 0)} in 30 days` : 'Give it a name, then choose what it can use.'}>
	{#snippet actions()}
		{#if agent}<Button variant="outline" disabled={changed} onclick={duplicate}>Duplicate</Button><Button variant="destructive" onclick={() => { folderToo = false; deleting = true; }}>Delete</Button>{/if}
		<Button disabled={(agent && !changed) || !draft.name.trim() || !draft.model.trim() || saving} onclick={save}>{agent ? 'Save changes' : 'Create agent'}</Button>
	{/snippet}

	<Tabs.Root bind:value={tab} class="gap-6">
		<div class="overflow-x-auto">
			<Tabs.List>
				<Tabs.Trigger value="basics">Basics</Tabs.Trigger>
				<Tabs.Trigger value="skills">Skills</Tabs.Trigger>
				<Tabs.Trigger value="mcp">MCP servers</Tabs.Trigger>
				<Tabs.Trigger value="files">Instructions</Tabs.Trigger>
				{#if agent}<Tabs.Trigger value="memory">Memory</Tabs.Trigger>{/if}
			</Tabs.List>
		</div>
		<Tabs.Content value="basics">
			<Field.FieldGroup class="max-w-xl">
				<Field.Field><Field.FieldLabel for="name">Name</Field.FieldLabel><Input id="name" bind:value={draft.name} /></Field.Field>
				<Field.Field><Field.FieldLabel for="about">What it’s for</Field.FieldLabel><Input id="about" bind:value={draft.about} /></Field.Field>
				<Field.Field><Field.FieldLabel for="provider">Provider</Field.FieldLabel><Pick id="provider" bind:value={() => draft.provider, chooseProvider} options={s.settings.providers.map((p) => p.name)} /></Field.Field>
				<Field.Field><Field.FieldLabel for="model">Model</Field.FieldLabel>
					{#if models.length}<Pick id="model" bind:value={draft.model} options={[...new Set([...models, draft.model])].filter(Boolean)} />
					{:else}<Input id="model" class="font-mono" placeholder={loading ? '' : 'The model’s full name'} bind:value={draft.model} />{/if}
					{#if harness !== 'claude'}<Field.FieldDescription class={listed.error ? 'text-destructive' : ''}>{listed.error ?? (listed.installing ? `Installing ${title}, which runs these models. This takes a minute or so.` : loading && !models.length ? 'Loading the list of models…' : `Runs in ${title} instead of Claude Code. If you change an agent over, it keeps its files and memories, but starts a new conversation.`)}</Field.FieldDescription>{/if}
				</Field.Field>
				<Field.Field>
					<Field.FieldLabel for="memory">Memory</Field.FieldLabel>
					<Pick id="memory" bind:value={draft.memory} options={[{ value: 'own', label: 'Its own' }, { value: 'shared', label: 'Shared with other agents' }]} />
					<Field.FieldDescription>{draft.memory === 'shared' ? 'It can search what other sharing agents remember, and they can search what it remembers from now on.' : 'No other agent can see what it remembers.'}</Field.FieldDescription>
				</Field.Field>
				<Field.Field orientation="horizontal"><Field.FieldContent><Field.FieldLabel for="important">Important</Field.FieldLabel><Field.FieldDescription>Keeps working by itself when your plan or the day’s limit is nearly used up and the others have to wait.</Field.FieldDescription></Field.FieldContent><Switch id="important" bind:checked={draft.important} /></Field.Field>
				<Field.Field>
					<Field.FieldLabel for="beat">Heartbeat</Field.FieldLabel>
					<Pick id="beat" bind:value={draft.heartbeat} options={beats} />
					<Field.FieldDescription>How often it checks in by itself, following HEARTBEAT.md.</Field.FieldDescription>
				</Field.Field>
				<Field.Field>
					<Field.FieldLabel for="folder">Working folder</Field.FieldLabel>
					<div class="flex items-center gap-3"><span id="folder" class="text-muted-foreground min-w-0 flex-1 truncate font-mono text-sm">{draft.folder || 'A new folder, named after the agent'}</span><Button variant="outline" size="sm" onclick={() => (choosing = true)}>Choose</Button></div>
				</Field.Field>
				<Field.FieldSet>
					<Field.FieldLegend variant="label">Extra folders</Field.FieldLegend>
					<Field.FieldDescription>Other folders it can work in, such as code repos. The agent is told what you write about each one.</Field.FieldDescription>
					{#each draft.extraFolders as f, i (f.path)}
						<div class="flex flex-col gap-2 border p-3">
							<div class="flex items-center gap-3"><span class="min-w-0 flex-1 truncate font-mono text-sm">{f.path}</span><Button variant="ghost" size="sm" aria-label="Remove {f.path}" onclick={() => draft.extraFolders.splice(i, 1)}>Remove</Button></div>
							<Input aria-label="What {f.path} is for" placeholder="What it’s for, and any rules" bind:value={f.about} />
							{#if now?.extraFolders.find((x) => x.path === f.path)?.missing}<Field.FieldDescription class="text-destructive">This folder can’t be found, so the agent isn’t using it.</Field.FieldDescription>{/if}
						</div>
					{/each}
					<Button class="w-fit" variant="outline" size="sm" onclick={() => (addingFolder = true)}>Add folder</Button>
				</Field.FieldSet>
				<Field.Field>
					<Field.FieldLabel for="token">Telegram bot</Field.FieldLabel>
					{#if !agent}
						<Field.FieldDescription>You can connect one once the agent is created.</Field.FieldDescription>
					{:else}
						<InputGroup.Root>
							<InputGroup.Input id="token" type="password" autocomplete="off" placeholder={now?.bot ? 'Paste a new token to replace it' : 'Paste a token from BotFather'} bind:value={token} />
							<InputGroup.Addon align="inline-end"><InputGroup.Button disabled={!token || connecting} onclick={connect}>{connecting ? 'Connecting…' : 'Connect'}</InputGroup.Button></InputGroup.Addon>
						</InputGroup.Root>
						<Field.FieldDescription class={now?.bot?.error ? 'text-destructive' : ''}>{!now?.bot ? 'Not connected' : now.bot.error ? now.bot.error : s.power.paused ? 'Stopped' : now.bot.username ? `Connected to @${now.bot.username}` : 'Connecting…'}</Field.FieldDescription>
						{#if now?.bot}<div class="flex gap-2"><Button variant="outline" size="sm" disabled={!now.bot.username || s.power.paused} onclick={test}>Send a test message</Button><Button variant="ghost" size="sm" onclick={() => (disconnecting = true)}>Disconnect</Button></div>{/if}
					{/if}
				</Field.Field>
			</Field.FieldGroup>
		</Tabs.Content>
		<Tabs.Content value="skills"><PickMany legend="skill" bind:chosen={draft.skills} options={skills} /></Tabs.Content>
		<Tabs.Content value="mcp">
			{#if s.mcp.length}<PickMany legend="server" bind:chosen={draft.mcp} options={s.mcp.map((m) => ({ id: m.id, about: m.about, error: m.error ?? undefined }))} />
			{:else}<p class="text-muted-foreground text-sm">No servers yet. <a class="underline" href={resolve('/mcp')}>Add one</a></p>{/if}
		</Tabs.Content>
		<Tabs.Content value="files" class="flex flex-col gap-4">
			<div class="flex flex-wrap gap-2" role="group" aria-label="File">
				{#each ['instructions', 'role', 'heartbeat'] as AgentFile[] as key (key)}<Button size="sm" variant={file === key ? 'secondary' : 'ghost'} aria-pressed={file === key} onclick={() => (file = key)}>{files[key].name}</Button>{/each}
			</div>
			{#if file === 'role'}<p class="text-muted-foreground text-sm">What it does, what to give it and what it won’t do. It’s told this every time, and the other agents can read it to see who should do what, so leave out anything private.</p>{/if}
			<Textarea class="min-h-96 font-mono" aria-label={files[file].name} spellcheck={false} bind:value={draft.texts[file]} />
		</Tabs.Content>
		{#if agent}
			<Tabs.Content value="memory"><MemoryList agent={agent.id} /></Tabs.Content>
		{/if}
	</Tabs.Root>
</Page>

<FolderDialog bind:open={choosing} title="Choose a working folder" action="Use this folder" start={draft.folder || '~'} onchoose={(p) => (draft.folder = p)} />
<FolderDialog bind:open={addingFolder} title="Add an extra folder" action="Add this folder" taken={draft.extraFolders.map((f) => f.path)} onchoose={(path) => draft.extraFolders.push({ path, about: '' })} />
<Confirm bind:open={disconnecting} title="Disconnect the bot?" text="{agent?.name} will stop answering on Telegram. To connect it again you’ll need its token from BotFather." action="Disconnect" onconfirm={() => change(api('DELETE', url('agents', agent!.id, 'bot')).then(() => ({})), 'Bot disconnected')} />
<AlertDialog.Root bind:open={deleting}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete {agent?.name}?</AlertDialog.Title>
			<AlertDialog.Description>It will stop answering, and its schedules will be paused. Shared skills aren’t affected.</AlertDialog.Description>
		</AlertDialog.Header>
		<div class="flex items-center gap-2"><Checkbox id="folder-too" bind:checked={folderToo} /><Label for="folder-too">Also delete its folder and memories</Label></div>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" onclick={() => { deleting = false; remove(); }}>Delete agent</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
