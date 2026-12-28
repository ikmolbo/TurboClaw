<script lang="ts">
	import { live } from '#lib/app/live.svelte.js';
	import { moment } from '#lib/app/format.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';

	/** How much of each plan is used: small, and always there. */
	const s = $derived(live.state!);
	const limit = $derived(s.settings.limits.plan_percent);
	const short = (name: string) => ({ '5-hour': '5h', weekly: 'Week', daily: 'Day' })[name] ?? name;
	const said = (w: { name: string; percent: number }) => `${Math.round(w.percent)}% of the ${w.name} allowance used`;
</script>

{#each s.plans as p (p.provider)}
	<Tooltip.Root>
		<Tooltip.Trigger class="text-muted-foreground flex items-center gap-3 text-xs tabular-nums" aria-label="Your {p.provider} plan: {p.windows.map(said).join(', ')}">
			{#each p.windows as w, i (w.name)}
				<span class={['items-center gap-1.5', i && w.percent < limit ? 'hidden sm:flex' : 'flex', w.percent >= limit && 'text-destructive']}>
					{short(w.name)}
					<span class="bg-muted h-1 w-8 overflow-hidden rounded-full"><span class="block h-full rounded-full {w.percent >= limit ? 'bg-destructive' : 'bg-sidebar-primary'}" style="width: {Math.min(100, w.percent)}%"></span></span>
					{Math.round(w.percent)}%
				</span>
			{/each}
		</Tooltip.Trigger>
		<Tooltip.Content>
			<div class="flex flex-col gap-1">
				<p class="font-medium">Your {p.provider} plan</p>
				{#each p.windows as w (w.name)}<p>{said(w)}. Starts again {moment(w.resetsAt)}</p>{/each}
			</div>
		</Tooltip.Content>
	</Tooltip.Root>
{/each}
