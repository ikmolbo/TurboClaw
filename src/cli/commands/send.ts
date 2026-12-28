import { tellPerson } from "../../lib/person";
import type { Config } from "../../config/index";

export async function sendCommand(args: string[], config?: Config): Promise<void> {
  // Get agent ID from env
  const agentId = process.env.TURBOCLAW_AGENT_ID;
  if (!agentId) {
    console.error("Error: TURBOCLAW_AGENT_ID environment variable is not set");
    process.exit(1);
  }

  // Parse --message flag
  const msgIndex = args.indexOf("--message");
  const message = msgIndex !== -1 ? args[msgIndex + 1] : undefined;

  if (!message) {
    console.error("Error: --message flag is required");
    process.exit(1);
  }

  if (message.trim() === "") {
    console.error("Error: --message value cannot be empty");
    process.exit(1);
  }

  // Get queue dir from env or use default
  const queueDir = process.env.TURBOCLAW_QUEUE_DIR;

  // Without a bot of its own, it mustn't go out through another agent's
  const sent = await tellPerson(config, agentId, message, queueDir);
  console.log(sent ? "Sent." : `Not sent: ${agentId} has no Telegram bot, or there are no allowed_users in the settings.`);
}
