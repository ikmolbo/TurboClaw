<script lang="ts">
	// onconfirm runs before the box closes, because closing can clear what the page was asking about
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	let { open = $bindable(false), title, text, action, onconfirm }: { open: boolean; title: string; text: string; action: string; onconfirm: () => void } = $props();
</script>

<AlertDialog.Root bind:open>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{title}</AlertDialog.Title>
			<AlertDialog.Description>{text}</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" onclick={() => { onconfirm(); open = false; }}>{action}</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
