import {browser} from '@wdio/globals';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {agentsFixture} from '../../../../tests/support/androidHerdr';
import {connectOwnedHost} from '../pageobjects/connect-owned-host';
import SideMenu from '../pageobjects/components/side-menu.component';
import {readEndpoint} from './hosts';

// The `herdr-agents` host: a Codex agent whose pane records every byte it is sent, a second Codex agent that waits for an answer,
// a Claude agent, a tab with no agent, and a recorded account report. The names of its tabs and sessions are the fixture's.
export {agentsFixture};
export type Receiver = 'receiver' | 'blockedReceiver';

// The fixture runs once per shard and its receivers keep every byte any spec sent them, so a spec reads only what arrived after it connected.
const skipped: Partial<Record<Receiver, number>> = {};
const receiverBytes = async (receiver: Receiver) => {
  const {directory} = await readEndpoint('herdr-agents');
  return readFile(join(directory, agentsFixture[receiver], 'received-bytes'), 'utf8').catch(() => '');
};
/** What the pane of the agent has received since this spec connected, byte for byte. */
const received = async (receiver: Receiver) => (await receiverBytes(receiver)).slice(skipped[receiver] ?? 0);
/** Waits until the agent has received exactly `expected`: a repeat or a stray byte fails it as surely as a missing one. */
export const waitForReceived = (receiver: Receiver, expected: string) =>
  browser.waitUntil(async () => (await received(receiver)) === expected, {timeout: 20_000, timeoutMsg: `The ${receiver} pane did not receive exactly ${JSON.stringify(expected)}`});
export const receivedNothing = async (receiver: Receiver) => (await received(receiver)) === '';

/**
 * Connects to the `herdr-agents` host and opens its Codex agent. The session is a plain SSH shell until a Herdr agent is chosen from
 * the side menu, which attaches the app to the Herdr server.
 */
export async function connectAgentsHost() {
  await connectOwnedHost({kind: 'herdr-agents', label: 'agents'});
  await SideMenu.openByEdgeSwipe();
  await SideMenu.openHerdrAgentIn(agentsFixture.codexTab);
  for (const receiver of ['receiver', 'blockedReceiver'] as const) skipped[receiver] = (await receiverBytes(receiver)).length;
}
