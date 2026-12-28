<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.js';
	type Option = string | { value: string; label: string };
	let { value = $bindable(), options, id, label }: { value: string; options: Option[]; id?: string; label?: string } = $props();
	const list = $derived(options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o)));
</script>

<Select.Root type="single" bind:value>
	<Select.Trigger {id} aria-label={label}>{list.find((o) => o.value === value)?.label ?? value}</Select.Trigger>
	<Select.Content>
		<Select.Group>
			{#each list as o (o.value)}<Select.Item value={o.value} label={o.label}>{o.label}</Select.Item>{/each}
		</Select.Group>
	</Select.Content>
</Select.Root>
