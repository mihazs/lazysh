/** How long a freshly launched agent has to report before the view stops saying it is starting. */
export const startingTimeoutMs = 45_000;
/** What the Agent view was showing when the launch was confirmed, so a change in it can be told apart from the old agent. */
export type Starting = {agent: string; folder: string; since: number; /** The pane (tmux, Zellij) or focused pane key (Herdr) that was followed before the launch. */before?: string};
/** The new agent has reported once the view follows an agent in another pane than before the launch. */
export const startingDone = (before: string | undefined, seen: string | undefined) => seen !== undefined && seen !== before;
/** Milliseconds left until the "has not reported yet" state; zero once the time has passed. */
export const startingRemaining = (since: number, now: number) => Math.max(0, since + startingTimeoutMs - now);
