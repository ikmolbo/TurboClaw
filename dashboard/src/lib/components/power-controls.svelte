<script lang="ts">
	import { api, change, live, restart } from '#lib/app/live.svelte.js';
	import Confirm from '#lib/app/Confirm.svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	let ask = $state<'stop' | 'restart' | ''>('');
	let busy = $state(false);
	const power = $derived(live.state!.power);
	const working = $derived(live.state!.agents.filter((a) => a.doing).map((a) => a.name));
	const interrupts = $derived(working.length ? `${working.join(' and ')} ${working.length > 1 ? 'are' : 'is'} working and will be interrupted. ` : '');
	const status = $derived(live.restarting ? 'Restarting…' : live.offline ? 'Not answering' : power.paused ? 'Stopped' : 'Running');

	async function set(action: 'start' | 'stop') {
		busy = true;
		await change(api('POST', `power/${action}`, {}).then(() => ({})), action === 'stop' ? 'TurboClaw stopped' : 'TurboClaw started');
		busy = false;
	}
</script>

<div class="flex flex-col gap-2 p-2 text-sm">
	<p class="flex items-center gap-2" role="status"><span class={['size-2 shrink-0', status === 'Running' ? 'bg-sidebar-primary' : status === 'Restarting…' ? 'bg-muted-foreground animate-pulse' : 'bg-destructive']}></span>{status}</p>
	<div class="flex gap-2">
		{#if power.paused}<Button class="flex-1" size="sm" disabled={busy || live.offline || live.restarting} onclick={() => set('start')}>Start</Button>
		{:else}<Button class="flex-1" variant="outline" size="sm" disabled={busy || live.offline || live.restarting} onclick={() => (ask = 'stop')}>Stop</Button>{/if}
		<Button class="flex-1" variant="outline" size="sm" disabled={busy || live.offline || live.restarting} onclick={() => (ask = 'restart')}>Restart</Button>
	</div>
</div>
<Confirm bind:open={() => ask === 'stop', (o) => { if (!o) ask = ''; }} title="Stop TurboClaw?" text="{interrupts}Agents, Telegram bots and schedules stop until you press Start. This page keeps working." action="Stop" onconfirm={() => set('stop')} />
<Confirm bind:open={() => ask === 'restart', (o) => { if (!o) ask = ''; }} title="Restart TurboClaw?" text="{interrupts}It takes up to half a minute, and this page reconnects by itself." action="Restart" onconfirm={restart} />
