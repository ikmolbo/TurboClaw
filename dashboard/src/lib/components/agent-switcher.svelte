<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { live } from '#lib/app/live.svelte.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { BotIcon, Tick02Icon, UnfoldMoreIcon } from '@hugeicons/core-free-icons';

	const sidebar = Sidebar.useSidebar();
	const current = $derived(page.route.id === '/agent/[id]' ? live.state!.agents.find((a) => a.id === page.params.id) : undefined);
	function open(id?: string) {
		sidebar.setOpenMobile(false);
		goto(id ? resolve('/agent/[id]', { id }) : resolve('/agent'));
	}
</script>

<Sidebar.Menu>
	<Sidebar.MenuItem>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Sidebar.MenuButton size="lg" class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground" {...props}>
						<div class="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-lg">
							<HugeiconsIcon icon={BotIcon} strokeWidth={2} class="size-4" />
						</div>
						<div class="flex flex-col gap-0.5 leading-none">
							<span class="font-semibold">TurboClaw</span>
							<span>{current?.name ?? 'All agents'}</span>
						</div>
						<HugeiconsIcon icon={UnfoldMoreIcon} strokeWidth={2} class="ms-auto" />
					</Sidebar.MenuButton>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class="w-(--bits-dropdown-menu-anchor-width)" align="start">
				<DropdownMenu.Group>
					<DropdownMenu.Item onSelect={() => open()}>All agents{#if !current}<HugeiconsIcon icon={Tick02Icon} strokeWidth={2} class="ms-auto" />{/if}</DropdownMenu.Item>
					{#each live.state!.agents as agent (agent.id)}
						<DropdownMenu.Item onSelect={() => open(agent.id)}>{agent.name}{#if agent.id === current?.id}<HugeiconsIcon icon={Tick02Icon} strokeWidth={2} class="ms-auto" />{/if}</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Group>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</Sidebar.MenuItem>
</Sidebar.Menu>
