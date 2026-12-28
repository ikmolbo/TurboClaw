<script lang="ts">
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import Confirm from '#lib/app/Confirm.svelte';
	import Unsaved from '#lib/app/Unsaved.svelte';
	import { api, change, live, showError, undoChange, type ChangeInfo, type Limits, type Saved } from '#lib/app/live.svelte.js';
	import { moment, zoneName } from '#lib/app/format.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';

	const s = $derived(live.state!);
	const read = () => ({
		defaultModel: live.state!.settings.defaultModel, timezone: live.state!.timezone, historyDays: String(live.state!.settings.historyDays),
		voice: { ...live.state!.settings.voice }, limits: Object.fromEntries(Object.entries(live.state!.settings.limits).map(([k, v]) => [k, String(v)])) as Record<keyof Limits, string>, users: live.state!.settings.users.join('\n')
	});
	let form = $state(read());
	let saved = $state(JSON.stringify(read()));
	let tab = $state('general');
	let file = $state<{ text: string; hash: string } | null>(null);
	let text = $state('');
	let history = $state<ChangeInfo[] | null>(null);
	let saving = $state(false);
	const formChanged = $derived(JSON.stringify(form) !== saved);
	const fileChanged = $derived(file !== null && text !== file.text);

	const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const zones = $derived([...new Set(['Europe/London', 'UTC', local, form.timezone])].map((z) => ({ value: z, label: zoneName(z) })));
	const days = $derived([...new Set(['30', '90', '365', form.historyDays])].map((d) => ({ value: d, label: d === '365' ? '1 year' : `${d} days` })));

	const limits = $derived<{ key: keyof Limits; label: string; about: string }[]>([
		{ key: 'plan_percent', label: 'How much of your plan to use, in percent', about: 'Of its 5-hour or weekly allowance. After that, only agents marked as important start work by themselves.' },
		{ key: 'session_minutes', label: 'One session, in minutes', about: 'For work you aren’t waiting for.' },
		{ key: 'agent_daily_sessions', label: 'Times an agent may be woken in a day', about: '' },
		{ key: 'goal_daily_wakes', label: 'Times agents may be woken for one goal or task in a day', about: 'Stops them passing work back and forth.' },
		...(s.used.isCharged ? [
			{ key: 'session_cost' as const, label: 'One session, in dollars', about: 'It stops there, and you can tell it to carry on.' },
			{ key: 'agent_daily_cost' as const, label: 'One agent in a day, in dollars', about: '' },
			{ key: 'daily_cost' as const, label: 'All agents in a day, in dollars', about: '' }
		] : [])
	]);

	function reset() {
		form = read();
		saved = JSON.stringify(form);
		file = null;
		if (tab === 'file') loadFile();
	}
	async function loadFile() {
		try {
			file = await api('GET', 'settings-file');
			text = file!.text;
		} catch (error) {
			showError(error);
		}
	}
	const loadHistory = () => api<ChangeInfo[]>('GET', 'changes').then((h) => (history = h), showError);
	function open(next: string) {
		if (next === 'file' && !fileChanged) loadFile();
		if (next === 'changes') loadHistory();
	}
	async function save() {
		saving = true;
		const result = tab === 'file'
			? await change(api<Saved>('PUT', 'settings-file', { text, hash: file!.hash }), 'Settings file saved', reset)
			: await change(api<Saved>('PUT', 'settings', {
				defaultModel: form.defaultModel, timezone: form.timezone, historyDays: Number(form.historyDays), voice: $state.snapshot(form.voice),
				limits: Object.fromEntries(Object.entries(form.limits).map(([k, v]) => [k, Number(v)])),
				users: form.users.split(/[\s,]+/).filter(Boolean).map(Number)
			}), 'Settings saved', reset);
		saving = false;
		if (result) reset();
	}

	type Kind = 'provider' | 'env';
	let key = $state({ open: false, kind: 'env' as Kind, isNew: false, name: '', value: '', url: '' });
	const keyOptional = $derived(key.isNew && key.kind === 'provider' && key.name.trim() === 'openai');
	let dropping = $state<{ kind: Kind; name: string } | null>(null);
	async function saveKey() {
		const { kind, name, value, url } = $state.snapshot(key);
		if (await change(api('PUT', 'keys', { kind, name, value, url }).then(() => ({})), `${name} saved`)) key.open = false;
	}
	const dropKey = () => change(api('DELETE', `keys?kind=${dropping!.kind}&name=${encodeURIComponent(dropping!.name)}`).then(() => ({})), `${dropping!.name} deleted`);
</script>

{#snippet keyRow(kind: Kind, name: string, about: string, end: string, inUse: boolean)}
	<li class="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
		<span class="min-w-40 flex-1"><span class="block font-medium">{name}</span><span class="text-muted-foreground">{about}</span></span>
		<span class="text-muted-foreground font-mono">{end || 'No key'}</span>
		<span class="flex gap-2">
			<Button variant="outline" size="sm" aria-label="Replace {name}" onclick={() => (key = { open: true, kind, isNew: false, name, value: '', url: '' })}>{end ? 'Replace' : 'Add key'}</Button>
			<Button variant="ghost" size="sm" aria-label="Delete {name}" disabled={inUse} onclick={() => (dropping = { kind, name })}>Delete</Button>
		</span>
	</li>
{/snippet}

<Unsaved changed={formChanged || fileChanged} />
<Page title="Settings">
	{#snippet actions()}{#if tab === 'general' || tab === 'file'}<Button disabled={saving || !(tab === 'file' ? fileChanged : formChanged)} onclick={save}>Save changes</Button>{/if}{/snippet}
	<Tabs.Root bind:value={() => tab, (v) => { tab = v; open(v); }} class="gap-6">
		<div class="overflow-x-auto"><Tabs.List><Tabs.Trigger value="general">General</Tabs.Trigger><Tabs.Trigger value="keys">Keys</Tabs.Trigger><Tabs.Trigger value="file">Settings file</Tabs.Trigger><Tabs.Trigger value="changes">Changes</Tabs.Trigger></Tabs.List></div>
		<Tabs.Content value="general">
			<Field.FieldGroup class="max-w-xl">
				<Field.Field><Field.FieldLabel for="model">Model for new agents</Field.FieldLabel><Pick id="model" bind:value={form.defaultModel} options={[...new Set([...s.models, form.defaultModel])]} /></Field.Field>
				<Field.Field><Field.FieldLabel for="zone">Time zone for schedules</Field.FieldLabel><Pick id="zone" bind:value={form.timezone} options={zones} /><Field.FieldDescription>Changing this moves everything that runs at a set time.</Field.FieldDescription></Field.Field>
				<Field.Field><Field.FieldLabel for="days">Keep activity for</Field.FieldLabel><Pick id="days" bind:value={form.historyDays} options={days} /></Field.Field>
				<Field.Field><Field.FieldLabel for="users">Who can message your bots</Field.FieldLabel><Textarea id="users" rows={3} bind:value={form.users} /><Field.FieldDescription>Telegram user IDs, one per line. The first one gets heartbeats and test messages.</Field.FieldDescription></Field.Field>
				<Field.Field orientation="horizontal"><Field.FieldContent><Field.FieldLabel for="voice">Voice messages</Field.FieldLabel><Field.FieldDescription>Turn them into text.</Field.FieldDescription></Field.FieldContent><Switch id="voice" bind:checked={form.voice.enabled} /></Field.Field>
				{#if form.voice.enabled}
					<Field.Field><Field.FieldLabel for="voice-provider">Voice provider</Field.FieldLabel><Pick id="voice-provider" bind:value={form.voice.provider} options={s.settings.providers.filter((p) => p.url || p.name === form.voice.provider).map((p) => p.name)} /><Field.FieldDescription>Any provider with a web address, set under Keys.</Field.FieldDescription></Field.Field>
					<Field.Field><Field.FieldLabel for="voice-model">Voice model</Field.FieldLabel><Input id="voice-model" class="font-mono" placeholder="whisper-large-v3-turbo" bind:value={form.voice.model} /></Field.Field>
				{/if}
				<Field.FieldSet>
					<Field.FieldLegend>Limits</Field.FieldLegend>
					<Field.FieldDescription>At a limit, work that agents start by themselves waits. You can still message them.{#if s.used.isCharged} Limits in dollars are only for agents whose provider charges for what they use, not for a subscription.{/if}</Field.FieldDescription>
					<div class="grid gap-4 sm:grid-cols-2">
						{#each limits as l (l.key)}<Field.Field><Field.FieldLabel for={l.key}>{l.label}</Field.FieldLabel><Input id={l.key} type="number" min="0" step="any" bind:value={() => form.limits[l.key], (v) => (form.limits[l.key] = String(v))} />{#if l.about}<Field.FieldDescription>{l.about}</Field.FieldDescription>{/if}</Field.Field>{/each}
					</div>
				</Field.FieldSet>
			</Field.FieldGroup>
		</Tabs.Content>
		<Tabs.Content value="keys" class="flex flex-col gap-6">
			<section class="flex flex-col gap-3">
				<div class="flex items-center justify-between"><h2 class="text-sm font-medium">Providers</h2><Button variant="outline" size="sm" onclick={() => (key = { open: true, kind: 'provider', isNew: true, name: '', value: '', url: '' })}>Add provider</Button></div>
				<ul class="flex flex-col divide-y border-y text-sm">{#each s.settings.providers as p (p.name)}{@render keyRow('provider', p.name, p.usedBy.length ? `Used by ${p.usedBy.join(', ')}${p.end ? '' : `, through the ${{ claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' }[p.harness]} sign-in`}` : 'Not used', p.end, p.usedBy.length > 0)}{/each}</ul>
			</section>
			<section class="flex flex-col gap-3">
				<div class="flex items-center justify-between"><h2 class="text-sm font-medium">Other values agents can use</h2><Button variant="outline" size="sm" onclick={() => (key = { open: true, kind: 'env', isNew: true, name: '', value: '', url: '' })}>Add value</Button></div>
				<ul class="flex flex-col divide-y border-y text-sm">{#each s.settings.env as e (e.name)}{@render keyRow('env', e.name, 'Available to every agent', e.end, false)}{:else}<li class="text-muted-foreground py-3">None yet.</li>{/each}</ul>
			</section>
		</Tabs.Content>
		<Tabs.Content value="file" class="flex flex-col gap-3">
			<p class="text-muted-foreground text-sm">The file behind these pages. It’s checked before it’s saved. Saved keys show as •••: leave those as they are.</p>
			<Textarea class="min-h-96 font-mono" aria-label="config.yaml" spellcheck={false} disabled={!file} bind:value={text} />
		</Tabs.Content>
		<Tabs.Content value="changes" class="flex flex-col gap-3">
			<p class="text-muted-foreground text-sm">Changes made here. One can be undone until something changes the same files again. Replacing or deleting a key can’t be undone, and clears the settings changes before it.</p>
			<ul class="flex flex-col divide-y border-y text-sm">
				{#each history ?? [] as c (c.id)}
					<li class="flex items-center gap-4 py-3"><span class="min-w-0 flex-1">{c.label}<span class="text-muted-foreground block">{moment(c.at)}</span></span><Button variant="outline" size="sm" disabled={!c.undoable} aria-label="Undo: {c.label}" onclick={async () => { await undoChange(c.id, reset); loadHistory(); }}>Undo</Button></li>
				{:else}<li class="text-muted-foreground py-3">{history ? 'No changes yet.' : 'Loading…'}</li>{/each}
			</ul>
		</Tabs.Content>
	</Tabs.Root>
</Page>

<Dialog.Root bind:open={key.open}>
	<Dialog.Content>
		<Dialog.Header><Dialog.Title>{key.isNew ? (key.kind === 'provider' ? 'Add provider' : 'Add value') : `Change ${key.name}`}</Dialog.Title><Dialog.Description>{key.isNew ? 'Once saved, only the last few characters are shown.' : 'The old one is replaced and can’t be brought back.'}</Dialog.Description></Dialog.Header>
		<Field.FieldGroup>
			{#if key.isNew}<Field.Field><Field.FieldLabel for="key-name">Name</Field.FieldLabel><Input id="key-name" placeholder={key.kind === 'provider' ? 'openrouter' : 'GH_TOKEN'} bind:value={key.name} /></Field.Field>{/if}
			{#if key.kind === 'provider' && key.isNew}<Field.Field><Field.FieldLabel for="key-url">Web address (not needed for well-known providers)</Field.FieldLabel><Input id="key-url" placeholder="https://api.example.com/v1" bind:value={key.url} /></Field.Field>{/if}
			<Field.Field><Field.FieldLabel for="key-value">{key.kind === 'provider' ? 'Key' : 'Value'}</Field.FieldLabel><Input id="key-value" type="password" autocomplete="off" bind:value={key.value} />{#if keyOptional}<Field.FieldDescription>Leave this empty to use the ChatGPT account Codex is signed in to on the machine TurboClaw runs on.</Field.FieldDescription>{/if}</Field.Field>
		</Field.FieldGroup>
		<Dialog.Footer><Button variant="outline" onclick={() => (key.open = false)}>Cancel</Button><Button disabled={!key.name.trim() || (!key.value.trim() && !keyOptional)} onclick={saveKey}>Save</Button></Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
<Confirm bind:open={() => dropping !== null, (o) => { if (!o) dropping = null; }} title="Delete {dropping?.name}?" text="It can’t be brought back." action="Delete" onconfirm={dropKey} />
