import { randomUUID } from "node:crypto";
import { db } from "../db.ts";
import { AppError } from "../errors.ts";
import { type GenieState, newState } from "./guard.ts";
import type { ChatMessage } from "./llm.ts";

export async function loadConversation(userId: string, id: string | undefined) {
  const conversationId = id ?? randomUUID();
  await db().query(
    "insert into conversations (id, user_id) values ($1, $2) on conflict do nothing", [conversationId, userId]);
  const { rows } = await db().query(
    "select messages, state from conversations where id = $1 and user_id = $2", [conversationId, userId]);
  if (!rows[0]) throw new AppError(404, "NO_CONVERSATION", "Conversation not found");
  return {
    id: conversationId,
    messages: rows[0].messages as ChatMessage[],
    state: { ...newState(), ...rows[0].state } as GenieState,
  };
}

export async function saveConversation(userId: string, id: string, messages: ChatMessage[], state: GenieState) {
  await db().query(
    "update conversations set messages = $3, state = $4, updated_at = now() where id = $1 and user_id = $2",
    [id, userId, JSON.stringify(messages), JSON.stringify(state)]);
}

export async function latestConversation(userId: string) {
  const { rows } = await db().query(
    "select id, messages from conversations where user_id = $1 and jsonb_array_length(messages) > 0 order by updated_at desc limit 1",
    [userId]);
  if (!rows[0]) return null;
  const messages = (rows[0].messages as ChatMessage[])
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
    .map((m) => ({ role: m.role, text: m.content as string }));
  return { id: rows[0].id as string, messages };
}
