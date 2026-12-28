<script lang="ts">
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import { Search01Icon } from '@hugeicons/core-free-icons';
	import * as Sidebar from "#lib/components/ui/sidebar/index.js";
	import { Label } from "#lib/components/ui/label/index.js";
	import type { WithElementRef } from "#lib/utils.js";
	import type { HTMLFormAttributes } from "svelte/elements";

	let { ref = $bindable(null), value = $bindable(''), ...restProps }: WithElementRef<HTMLFormAttributes> & { value?: string } = $props();
</script>

<form bind:this={ref} {...restProps}>
	<Sidebar.Group class="py-0">
		<Sidebar.GroupContent class="relative">
			<Label for="search" class="sr-only">Search</Label>
			<Sidebar.Input id="search" placeholder="Search..." bind:value class="ps-8" />
			<HugeiconsIcon icon={Search01Icon} strokeWidth={2}
				class="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 opacity-50 select-none"
			/>
		</Sidebar.GroupContent>
	</Sidebar.Group>
</form>
