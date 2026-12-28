<script lang="ts">
	import { resolve } from '$app/paths';
	import Page from '#lib/app/Page.svelte';
	import RunSheet from '#lib/app/RunSheet.svelte';
	import { agentName, api, live, refresh, showError, type Problem } from '#lib/app/live.svelte.js';
	import { clock, day, length, moment, money } from '#lib/app/format.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { Alert02Icon, Tick02Icon } from '@hugeicons/core-free-icons';

	const s = $derived(live.state!);
	let run = $state('');
	const next = $derived((s.power.paused ? [] : s.jobs).filter((j) => j.next).sort((a, b) => a.next! - b.next!).slice(0, 6));
	const link = (p: Problem) => (p.page === 'agent' && p.about ? resolve('/[id]', { id: p.about }) : p.page === 'agent' ? resolve('/agent') : p.page === 'goals' ? resolve('/goals/[id]', { id: p.about! }) : p.page === 'tasks' ? resolve('/tasks') : p.page === 'jobs' ? resolve('/schedules') : p.page === 'mcp' ? resolve('/mcp') : p.page === 'skills' ? resolve('/skills') : resolve('/settings'));
	const seen = (p: Problem) => api('POST', 'seen', { id: p.id }).then(refresh, showError);
</script>

<Page title="Home">
	{#if s.power.paused}
		<p class="text-muted-foreground text-sm">TurboClaw is stopped. Agents, bots and schedules won’t do anything until you press Start in the menu.</p>
	{/if}
	{#if s.problems.length}
		<Card.Root>
			<Card.Header><Card.Title>Needs attention</Card.Title></Card.Header>
			<Card.Content>
				<ul class="flex flex-col divide-y">
					{#each s.problems as p (p.id)}
						<li class="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
							<span class="bg-destructive/15 text-destructive flex size-8 shrink-0 items-center justify-center"><HugeiconsIcon icon={Alert02Icon} strokeWidth={2} class="size-4" /></span>
							<span class="min-w-48 flex-1">{p.title}<span class="text-muted-foreground block wrap-anywhere">{p.why}</span></span>
							<span class="flex gap-2">
								{#if p.past}<Button variant="ghost" size="sm" onclick={() => seen(p)}>Dismiss</Button>{/if}
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
								<Button variant="secondary" size="sm" href={link(p)} aria-label="Open: {p.title}">Open</Button>
							</span>
						</li>
					{/each}
				</ul>
			</Card.Content>
		</Card.Root>
	{:else if !s.power.paused}
		<p class="text-muted-foreground flex items-center gap-2 text-sm"><HugeiconsIcon icon={Tick02Icon} strokeWidth={2} class="text-sidebar-primary size-4" />Everything is working.</p>
	{/if}

	{#if s.used.total >= 0.01}<p class="text-muted-foreground text-sm">Used today: about {money(s.used.total)} of {money(s.settings.limits.daily_cost)}, at API prices.</p>{/if}
	{#each s.plans as p (p.provider)}<p class="text-muted-foreground text-sm">Your {p.provider} plan: {p.windows.map((w) => `${w.percent}% of the ${w.name} allowance used, until ${moment(w.resetsAt)}`).join('; ')}.</p>{/each}
	<div class="grid auto-rows-min gap-4 md:grid-cols-3">
		{#each s.agents as agent (agent.id)}
			<Card.Root>
				<Card.Header>
					<Card.Title>{agent.name}</Card.Title>
					<Card.Description>{agent.about || agent.model}</Card.Description>
					<Card.Action><Badge variant={agent.doing ? 'default' : 'secondary'}>{agent.doing ? 'Working' : s.power.paused ? 'Stopped' : 'Idle'}</Badge></Card.Action>
				</Card.Header>
				<Card.Content class="line-clamp-3 flex-1 wrap-anywhere">{agent.doing ? `${agent.doing.title} (${length(Date.now() - agent.doing.since)})` : agent.last ? `Last: ${agent.last.title}` : 'Nothing yet'}</Card.Content>
				<Card.Footer><Button variant="outline" size="sm" href={resolve('/[id]', { id: agent.id })}>Open {agent.name}</Button></Card.Footer>
			</Card.Root>
		{/each}
	</div>

	<div class="grid items-start gap-4 lg:grid-cols-3">
		<Card.Root class="lg:col-span-2">
			<Card.Header>
				<Card.Title>Latest activity</Card.Title>
				<Card.Action><Button variant="ghost" size="sm" href={resolve('/activity')}>View all</Button></Card.Action>
			</Card.Header>
			<Card.Content>
				<ul class="flex flex-col divide-y">
					{#each s.recent.slice(0, 5) as r (r.id)}
						<li><button class="hover:bg-muted/50 flex w-full items-center gap-4 py-3 text-left" onclick={() => (run = r.id)}><span class="min-w-0 flex-1"><span class="block truncate">{r.title}</span><span class="text-muted-foreground block">{agentName(r.agentId)}</span></span>{#if r.status === 'failed'}<Badge variant="destructive">Failed</Badge>{/if}<span class="text-muted-foreground shrink-0 text-end">{day(r.startedAt) === 'Today' ? clock(r.startedAt) : moment(r.startedAt)}</span></button></li>
					{:else}
						<li class="text-muted-foreground py-3">Nothing yet. It will show up here as agents work.</li>
					{/each}
				</ul>
			</Card.Content>
		</Card.Root>
		<Card.Root>
			<Card.Header>
				<Card.Title>Coming up</Card.Title>
				<Card.Action><Button variant="ghost" size="sm" href={resolve('/schedules')}>View all</Button></Card.Action>
			</Card.Header>
			<Card.Content>
				<ul class="flex flex-col divide-y">
					{#each next as job (job.id)}
						<li class="flex items-center gap-4 py-3"><span class="min-w-0 flex-1">{job.name}<span class="text-muted-foreground block">{agentName(job.agent)}</span></span><span class="text-muted-foreground shrink-0">{moment(job.next!)}</span></li>
					{:else}
						<li class="text-muted-foreground py-3">{s.power.paused ? 'Nothing runs while TurboClaw is stopped.' : 'Nothing is scheduled.'}</li>
					{/each}
				</ul>
			</Card.Content>
		</Card.Root>
	</div>
</Page>
<RunSheet bind:id={run} />
