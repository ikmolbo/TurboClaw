<script lang="ts">
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import { live } from '#lib/app/live.svelte.js';
	import { tokens } from '#lib/app/format.js';
	import * as Item from '#lib/components/ui/item/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { ArrowRight01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
</script>

<Page title="Agents">
	{#snippet actions()}<Button href={resolve('/agent/[id]', { id: 'new' })}><HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} data-icon="inline-start" />New agent</Button>{/snippet}
	<Item.Group>
		{#each live.state!.agents as agent (agent.id)}
			<Item.Root variant="outline">
				{#snippet child({ props })}
					<a href={resolve('/agent/[id]', { id: agent.id })} {...props}>
						<Item.Content>
							<Item.Title>{agent.name}</Item.Title>
							<Item.Description>{[agent.about, agent.model, agent.bot ? (agent.bot.username ? `@${agent.bot.username}` : 'Telegram bot') : 'No Telegram bot'].filter(Boolean).join(' · ')}</Item.Description>
						</Item.Content>
						<Item.Actions><span class="text-muted-foreground hidden text-sm sm:block">{tokens(agent.tokens)} in 30 days</span><HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} class="size-4" /></Item.Actions>
					</a>
				{/snippet}
			</Item.Root>
		{:else}
			<p class="text-muted-foreground text-sm">No agents yet.</p>
		{/each}
	</Item.Group>
</Page>
