/** Reaching an agent's person on Telegram, through the agent's own bot. */

import type { Config } from "../config";
import { writeOutgoing } from "./queue";

/** Null if the agent has no bot, or there's nobody to write to. */
export function personOf(config: Config | undefined, agentId: string | undefined): { chat: string; botToken: string } | null {
  const agent = agentId ? config?.agents?.[agentId] : undefined;
  const chat = agent?.heartbeat?.telegram_chat_id ?? config?.allowed_users?.[0];
  return agent?.telegram?.bot_token && chat ? { chat: String(chat), botToken: agent.telegram.bot_token } : null;
}

/** Says whether it could be sent. */
export async function tellPerson(config: Config | undefined, agentId: string | undefined, message: string, queueDir?: string): Promise<boolean> {
  const person = personOf(config, agentId);
  if (!person) return false;
  await writeOutgoing({ channel: "telegram", senderId: person.chat, message, timestamp: Date.now(), botToken: person.botToken }, queueDir);
  return true;
}
