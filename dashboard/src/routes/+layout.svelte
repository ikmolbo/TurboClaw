<script lang="ts">
	import './layout.css';
	import favicon from '#lib/assets/favicon.svg';
	import { afterNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { ModeWatcher, toggleMode } from 'mode-watcher';
	import { onMount } from 'svelte';
	import { keepFresh, live } from '#lib/app/live.svelte.js';
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import PlanUsage from '#lib/app/PlanUsage.svelte';
	import AppSidebar from '#lib/components/app-sidebar.svelte';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { SunMoonIcon } from '@hugeicons/core-free-icons';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
	onMount(keepFresh);
	// SvelteKit always ends the front page's address with a slash. Show /agents, not /agents/
	afterNavigate(() => {
		const { pathname, search, hash } = location;
		if (pathname === resolve('/') && pathname !== '/') replaceState(pathname.slice(0, -1) + search + hash, page.state);
	});
	const names: Record<string, string> = { '/': 'Home', '/activity': 'Activity', '/schedules': 'Schedules', '/goals': 'Goals', '/tasks': 'Tasks', '/agent': 'Agents', '/mcp': 'MCP servers', '/skills': 'Skills', '/memory': 'Memory', '/settings': 'Settings' };
	const id = $derived(page.params.id);
	const parent = $derived(page.route.id === '/[id]' ? { name: 'Agents', url: resolve('/agent') } : page.route.id === '/goals/[id]' ? { name: 'Goals', url: resolve('/goals') } : page.route.id === '/skills/[id]' ? { name: 'Skills', url: resolve('/skills') } : null);
	const here = $derived(
		!parent ? (names[page.route.id ?? ''] ?? 'Not found')
		: id === 'new' ? (parent.name === 'Agents' ? 'New agent' : 'New skill')
		: parent.name === 'Agents' ? (live.state?.agents?.find((a) => a.id === id)?.name ?? 'Not found') : parent.name === 'Goals' ? (live.state?.goals.find((g) => String(g.id) === id)?.title ?? 'Not found') : id
	);
</script>

<svelte:head><link rel="icon" href={favicon} /></svelte:head>
<ModeWatcher defaultMode="dark" modeStorageKey="turboclaw-mode" />
<Toaster position="bottom-center" />
{#if live.state}
<Tooltip.Provider>
	<Sidebar.Provider>
		<AppSidebar />
		<Sidebar.Inset class="min-w-0">
			<header class="flex h-16 shrink-0 items-center gap-2 border-b px-4">
				<Sidebar.Trigger class="-ms-1" />
				<Separator orientation="vertical" class="me-2 data-vertical:h-4 data-vertical:self-auto" />
				<Breadcrumb.Root>
					<Breadcrumb.List>
						{#if parent}
							<Breadcrumb.Item><Breadcrumb.Link href={parent.url}>{parent.name}</Breadcrumb.Link></Breadcrumb.Item>
							<Breadcrumb.Separator />
						{/if}
						<Breadcrumb.Item><Breadcrumb.Page>{here}</Breadcrumb.Page></Breadcrumb.Item>
					</Breadcrumb.List>
				</Breadcrumb.Root>
				<div class="ms-auto flex items-center gap-3">
					{#if live.offline || live.restarting}<span class="text-muted-foreground text-sm" role="status">{live.restarting ? 'Restarting…' : 'Can’t reach TurboClaw. Trying again…'}</span>{:else}<PlanUsage />{/if}
					<Button variant="ghost" size="icon" aria-label="Switch between light and dark" onclick={toggleMode}><HugeiconsIcon icon={SunMoonIcon} strokeWidth={2} /></Button>
				</div>
			</header>
			{@render children()}
		</Sidebar.Inset>
	</Sidebar.Provider>
</Tooltip.Provider>
{:else}
	<p class="text-muted-foreground p-6 text-sm" role="status">{live.offline ? 'Can’t reach TurboClaw. Trying again…' : 'Loading…'}</p>
{/if}
