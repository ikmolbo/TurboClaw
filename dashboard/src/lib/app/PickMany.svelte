<script lang="ts">
	import * as Field from '#lib/components/ui/field/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	type Option = { id: string; about: string; note?: string; error?: string; locked?: boolean };
	let { legend, options, chosen = $bindable() }: { legend: string; options: Option[]; chosen: string[] } = $props();
	const set = (id: string, on: boolean) => (chosen = on ? [...chosen, id] : chosen.filter((c) => c !== id));
</script>

<Field.FieldSet>
	<Field.FieldLegend class="sr-only">{legend}</Field.FieldLegend>
	<Field.FieldGroup class="grid gap-4 md:grid-cols-2">
		{#each options as o (o.id)}
			<Field.Field orientation="horizontal" data-disabled={o.locked || undefined}>
				<Checkbox id="{legend}-{o.id}" disabled={o.locked} bind:checked={() => o.locked || chosen.includes(o.id), (on) => set(o.id, on)} />
				<Field.FieldContent class="min-w-0">
					<Field.FieldLabel for="{legend}-{o.id}">{o.id}</Field.FieldLabel>
					<Field.FieldDescription class="line-clamp-2">{o.about}</Field.FieldDescription>
					{#if o.note}<Field.FieldDescription>{o.note}</Field.FieldDescription>{/if}
					{#if o.error}<Field.FieldDescription class="text-destructive">{o.error}</Field.FieldDescription>{/if}
				</Field.FieldContent>
			</Field.Field>
		{/each}
	</Field.FieldGroup>
</Field.FieldSet>
