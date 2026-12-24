import {browser, expect} from '@wdio/globals';
import {connectOwnedHost} from '../../pageobjects/connect-owned-host';
import SessionsPanel from '../../pageobjects/components/sessions-panel.component';
import Terminal from '../../pageobjects/terminal.page';
import {resetApp} from '../../support/app';
import {readEndpoint} from '../../support/hosts';
import {attachedClients, ownedSession, type Multiplexer} from '../../support/muxClients';

// `list` is the button that asks for sessions the panel does not show at once, `row` names the Attach button of the owned session,
// and `paints` is what that session prints, so the attached terminal shows it and not a new one.
const backends: Record<Multiplexer, {list?: string; row: string; paints: string}> = {
  tmux: {row: ownedSession.tmux, paints: 'TMUX_ALPHA_'},
  rmux: {list: 'Browse rmux sessions', row: ownedSession.rmux, paints: 'RMUX_ALPHA_'},
  herdr: {list: 'List herdr sessions', row: `herdr ${ownedSession.herdr}`, paints: 'OWNED_QUESTION'},
  zellij: {list: 'List zellij sessions', row: `zellij ${ownedSession.zellij}`, paints: 'ZELLIJ_ALPHA_'},
};

describe('Choose a multiplexer session after connecting', () => {
  afterEach(resetApp);

  for (const [kind, {list, row, paints}] of Object.entries(backends) as [Multiplexer, (typeof backends)[Multiplexer]][]) {
    it(`lists the ${kind} session without attaching, then attaches the chosen one`, async () => {
      const endpoint = await readEndpoint(kind);
      const name = await connectOwnedHost({kind, label: kind, chooseSession: true});
      const server = ownedSession[kind];

      if (list) await SessionsPanel.list(list);
      await SessionsPanel.in(() => expect(SessionsPanel.attachButton(row)).toBeDisplayed({wait: 30_000}));
      expect(await attachedClients(kind, endpoint)).toBe(0);

      await SessionsPanel.attach(row);
      await Terminal.in(() => expect(Terminal.screen(`${name} / ${server}`)).toHaveText(expect.stringContaining(paints), {wait: 30_000}));
      await browser.waitUntil(async () => await attachedClients(kind, endpoint) === 1, {timeout: 10_000, timeoutMsg: `The ${kind} session did not get exactly one client`});
      // The plain terminal of the connection stays open beside the attached one.
      await Terminal.in(() => expect(Terminal.screen(name)).toExist());
    });
  }
});
