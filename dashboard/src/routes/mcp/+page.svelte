<script lang="ts">
	import { toast } from 'svelte-sonner';
	import Page from '#lib/app/Page.svelte';
	import Pick from '#lib/app/Pick.svelte';
	import Confirm from '#lib/app/Confirm.svelte';
	import { api, change, live, names, refresh, showError, url, type Mcp, type Saved } from '#lib/app/live.svelte.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { PlusSignIcon } from '@hugeicons/core-free-icons';

	const s = $derived(live.state!);
	const blank = { id: '', about: '', kind: 'url' as Mcp['kind'], target: '', keys: [] as Mcp['keys'] };
	let draft = $state({ ...blank });
	let editing = $state('');
	let open = $state(false);
	let deleting = $state(false);
	let saving = $state(false);
	let added = $state('');
	let testing = $state<string[]>([]);
	const users = $derived(s.mcp.find((m) => m.id === editing)?.usedBy ?? []);

	function edit(server?: Mcp) {
		draft = server ? { id: server.id, about: server.about, kind: server.kind, target: server.target, keys: [...server.keys] } : { ...blank };
		editing = server?.id ?? '';
		added = '';
		open = true;
	}
	async function save() {
		const keys: Record<string, string> = {};
		for (const line of added.split('\n').filter((l) => l.trim())) {
			// "KEY=value" for a command, and also "Header: value" for a web address
			const m = line.match(draft.kind === 'url' ? /^\s*([\w-]+)\s*[=:]\s*(.+)$/ : /^\s*(\w+)\s*=\s*(.+)$/);
			if (!m) return void toast.error(`This line isn’t a name and a value: ${line.slice(0, 12)}…`);
			keys[m[1]] = m[2].trim();
		}
		saving = true;
		const body = { ...$state.snapshot(draft), keys, keep: draft.keys.map((k) => k.name) };
		const result = await change(editing ? api<Saved>('PUT', url('mcp', editing), body) : api<Saved>('POST', 'mcp', body), 'Server saved');
		saving = false;
		if (!result) return;
		open = false;
		test(result.id!);
	}
	async function test(id: string) {
		testing = [...testing, id];
		try {
			const { error, tools } = await api<{ error: string | null; tools: string[] }>('POST', url('mcp', id, 'test'), {});
			if (error) toast.error(`${id}: ${error}`);
			else toast.success(`${id} connected. ${tools.length} tool${tools.length === 1 ? '' : 's'}`);
			await refresh();
		} catch (error) {
			showError(error);
		}
		testing = testing.filter((t) => t !== id);
	}
	async function remove() {
		if (await change(api<Saved>('DELETE', url('mcp', editing)), 'Server deleted')) open = false;
	}
</script>

<Page title="MCP servers" about="Extra tools for your agents. Turn each one on from the agent’s page.">
	{#snippet actions()}<Button onclick={() => edit()}><HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} data-icon="inline-start" />Add server</Button>{/snippet}
	<ul class="flex flex-col divide-y border-y text-sm">
		{#each s.mcp as server (server.id)}
			<li class="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
				<div class="min-w-56 flex-1">
					<p class="flex items-center gap-2 font-medium">{server.id}<Badge variant={server.error ? 'destructive' : server.checked ? 'secondary' : 'outline'}>{testing.includes(server.id) ? 'Testing…' : server.error ? 'Not connecting' : server.checked ? 'Connected' : 'Not tested'}</Badge></p>
					<p class="text-muted-foreground">{[server.about, server.usedBy.length ? `Used by ${names(server.usedBy)}` : 'Not used'].filter(Boolean).join(' · ')}</p>
					{#if server.error}<p class="text-destructive pt-1 wrap-anywhere">{server.error}</p>{:else if server.tools.length}<p class="text-muted-foreground pt-1 font-mono text-xs wrap-anywhere">{server.tools.join(', ')}</p>{/if}
				</div>
				<div class="flex gap-2"><Button variant="outline" size="sm" disabled={testing.includes(server.id)} onclick={() => test(server.id)}>Test</Button><Button variant="outline" size="sm" onclick={() => edit(server)}>Edit</Button></div>
			</li>
		{:else}
			<li class="text-muted-foreground py-4">No servers yet.</li>
		{/each}
	</ul>
</Page>

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90svh] overflow-y-auto sm:max-w-lg">
		<Dialog.Header><Dialog.Title>{editing ? 'Edit server' : 'Add server'}</Dialog.Title><Dialog.Description>Connect by web address, or run a command on the machine TurboClaw runs on.</Dialog.Description></Dialog.Header>
		<Field.FieldGroup>
			<Field.Field><Field.FieldLabel for="mcp-name">Name</Field.FieldLabel><Input id="mcp-name" placeholder="calendar" bind:value={() => draft.id, (v) => (draft.id = v.replace(/[^\w-]+/g, '-'))} /></Field.Field>
			<Field.Field><Field.FieldLabel for="mcp-about">What it’s for</Field.FieldLabel><Input id="mcp-about" bind:value={draft.about} /></Field.Field>
			<Field.Field><Field.FieldLabel for="mcp-kind">Type</Field.FieldLabel><Pick id="mcp-kind" bind:value={draft.kind} options={[{ value: 'url', label: 'Web address' }, { value: 'command', label: 'Command' }]} /></Field.Field>
			<Field.Field><Field.FieldLabel for="mcp-target">{draft.kind === 'url' ? 'Web address' : 'Command'}</Field.FieldLabel><Input id="mcp-target" class="font-mono" placeholder={draft.kind === 'url' ? 'https://' : 'npx some-mcp-server'} bind:value={draft.target} /></Field.Field>
			<Field.Field>
				<Field.FieldLabel for="mcp-secrets">Keys it needs</Field.FieldLabel>
				{#each draft.keys as key (key.name)}
					<div class="flex items-center gap-3 text-sm"><span class="min-w-0 flex-1 truncate font-mono">{key.name}</span><span class="text-muted-foreground font-mono">{key.end}</span><Button variant="ghost" size="sm" aria-label="Remove {key.name}" onclick={() => (draft.keys = draft.keys.filter((k) => k !== key))}>Remove</Button></div>
				{/each}
				<Textarea id="mcp-secrets" class="font-mono" rows={3} placeholder={draft.kind === 'url' ? 'Authorization: Bearer …' : 'API_KEY=…'} bind:value={added} />
				<Field.FieldDescription>One per line. Optional.</Field.FieldDescription>
			</Field.Field>
		</Field.FieldGroup>
		<Dialog.Footer>
			{#if editing}<Button variant="destructive" class="sm:mr-auto" onclick={() => (deleting = true)}>Delete</Button>{/if}
			<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
			<Button disabled={!draft.id || !draft.target.trim() || saving} onclick={save}>Save server</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
<Confirm bind:open={deleting} title="Delete {editing}?" text={users.length ? `${names(users)} will lose these tools.` : 'No agents are using it.'} action="Delete server" onconfirm={remove} />
