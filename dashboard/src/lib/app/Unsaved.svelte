<script lang="ts">
	import { beforeNavigate, goto } from '$app/navigation';
	import Confirm from './Confirm.svelte';

	/** Asks before leaving a page with unsaved changes. */
	let { changed }: { changed: boolean } = $props();
	let open = $state(false);
	let leaving = false;
	let target = '';

	beforeNavigate((nav) => {
		if (!changed || leaving) return;
		nav.cancel();
		// Closing the tab shows the browser's own question instead
		if (nav.willUnload || !nav.to) return;
		target = nav.to.url.href;
		open = true;
	});
	async function leave() {
		leaving = true;
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		await goto(target);
		leaving = false;
	}
</script>

<Confirm bind:open title="Leave without saving?" text="Your changes on this page will be lost." action="Leave" onconfirm={leave} />
