<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { live } from '#lib/app/live.svelte.js';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { PlusSignIcon } from '@hugeicons/core-free-icons';
	import SearchForm from './search-form.svelte';
	import AgentSwitcher from './agent-switcher.svelte';
	import PowerControls from './power-controls.svelte';
	import type { ComponentProps } from 'svelte';

	let { ref = $bindable(null), ...restProps }: ComponentProps<typeof Sidebar.Root> = $props();
	const sidebar = Sidebar.useSidebar();
	let search = $state('');

	type Link = { title: string; url: string };
	const agents = $derived(live.state!.agents.map((a): Link => ({ title: a.name, url: resolve('/[id]', { id: a.id }) })));
	const nav = $derived([
		{ title: 'Overview', items: [{ title: 'Home', url: resolve('/').replace(/\/$/, '') }, { title: 'Activity', url: resolve('/activity') }, { title: 'Goals', url: resolve('/goals') }, { title: 'Tasks', url: resolve('/tasks') }, { title: 'Schedules', url: resolve('/schedules') }] },
		{ title: 'Agents', items: agents },
		{ title: 'Set up', items: [{ title: 'Skills', url: resolve('/skills') }, { title: 'MCP servers', url: resolve('/mcp') }, { title: 'Memory', url: resolve('/memory') }, { title: 'Settings', url: resolve('/settings') }] }
	]);
	const found = $derived.by(() => {
		const has = (t: string) => t.toLowerCase().includes(search.trim().toLowerCase());
		return [
			{ title: 'Pages', items: [...nav[0].items, ...nav[2].items] },
			{ title: 'Agents', items: agents },
			{ title: 'Skills', items: live.state!.skills.filter((s) => !s.hidden).map((s): Link => ({ title: s.name, url: resolve('/skills/[id]', { id: s.name }) })) },
			{ title: 'Goals', items: live.state!.goals.map((g): Link => ({ title: g.title, url: resolve('/goals/[id]', { id: String(g.id) }) })) },
			{ title: 'Schedules', items: live.state!.jobs.map((j): Link => ({ title: j.name, url: resolve('/schedules') })) }
		].map((g) => ({ ...g, items: g.items.filter((i) => has(i.title)) })).filter((g) => g.items.length);
	});
	const groups = $derived(search.trim() ? found : nav);
	const path = $derived(page.url.pathname.replace(/\/$/, ''));
	const active = (url: string) => {
		const u = url.replace(/\/$/, '');
		return path === u || ((u === resolve('/skills') || u === resolve('/goals')) && path.startsWith(u + '/'));
	};
	function done() {
		search = '';
		sidebar.setOpenMobile(false);
	}
	function first(e: SubmitEvent) {
		e.preventDefault();
		const url = search.trim() && found[0]?.items[0].url;
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		if (url) { goto(url); done(); }
	}
</script>

<Sidebar.Root {...restProps} bind:ref>
	<Sidebar.Header>
		<AgentSwitcher />
		<SearchForm bind:value={search} onsubmit={first} />
	</Sidebar.Header>
	<Sidebar.Content>
		{#each groups as group (group.title)}
			<Sidebar.Group>
				<Sidebar.GroupLabel>{group.title}</Sidebar.GroupLabel>
				<Sidebar.GroupContent>
					<Sidebar.Menu>
						{#each group.items as item, i (i)}
							<Sidebar.MenuItem>
								<Sidebar.MenuButton isActive={active(item.url)}>
									{#snippet child({ props })}
										<a href={item.url} {...props} onclick={done}>{item.title}</a>
									{/snippet}
								</Sidebar.MenuButton>
							</Sidebar.MenuItem>
						{/each}
					</Sidebar.Menu>
					{#if group.title === 'Agents' && !search.trim()}
						<Button class="mx-2 mt-2" variant="outline" size="sm" href={resolve('/[id]', { id: 'new' })} onclick={done}><HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} data-icon="inline-start" />New agent</Button>
					{/if}
				</Sidebar.GroupContent>
			</Sidebar.Group>
		{:else}
			<p class="text-muted-foreground px-4 text-sm">Nothing found.</p>
		{/each}
	</Sidebar.Content>
	<Sidebar.Footer><PowerControls /></Sidebar.Footer>
	<Sidebar.Rail />
</Sidebar.Root>
