import type { LiveEvent } from "../../api/types";

/** A live notification is for this user when it names them, or names nobody (everyone). */
export function isForUser(event: LiveEvent<"notification">, userId: string | undefined): boolean {
  return event.data.user_ids.length === 0 || (userId !== undefined && event.data.user_ids.includes(userId));
}
