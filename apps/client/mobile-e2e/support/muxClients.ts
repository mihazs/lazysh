import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {runningHerdrDisplayClients} from '../../../../tests/support/androidHerdr';
import {tmuxDisplayClients} from '../../../../tests/support/androidTmux';
import {zellijClientCount} from '../../../../tests/support/androidZellij';
import type {Endpoint} from './hosts';

// How many display clients the owned session of a host has, asked of the host itself and never of the app's screen.

const run = promisify(execFile);

export type Multiplexer = 'tmux' | 'rmux' | 'herdr' | 'zellij';
/** The session each owned host serves. */
export const ownedSession = {tmux: 'owned-tmux', rmux: 'owned-rmux', herdr: 'owned-guard', zellij: 'owned-zellij'} as const;

/** Runs the host's private copy of a multiplexer with only that host's private directories in its environment. */
async function ask(endpoint: Endpoint, binary: string, args: string[], directories: Record<string, string>) {
  const env: NodeJS.ProcessEnv = {PATH: '/usr/bin:/bin', HOME: endpoint.directory, LANG: 'C.UTF-8'};
  for (const [name, child] of Object.entries(directories)) env[name] = join(endpoint.directory, child);
  return (await run(join(endpoint.directory, binary), args, {env, timeout: 10_000})).stdout;
}

export async function attachedClients(kind: Multiplexer, endpoint: Endpoint): Promise<number> {
  // The app's own control-mode client (the tab strip) is not a display of the session.
  const listClients = ['list-clients', '-t', `=${ownedSession[kind]}`, '-F', '#{client_control_mode}'];
  if (kind === 'tmux') return tmuxDisplayClients(await ask(endpoint, 'bin/tmux', ['-L', 'default', ...listClients], {TMUX_TMPDIR: 'tmux'}));
  if (kind === 'rmux') return tmuxDisplayClients(await ask(endpoint, 'rmux-install/bin/rmux', ['-u', '-L', 'default', ...listClients], {RMUX_TMPDIR: 'rmux'}));
  if (kind === 'herdr') return runningHerdrDisplayClients(join(endpoint.directory, 'bin/herdr'), ownedSession.herdr);
  return zellijClientCount(await ask(endpoint, 'bin/zellij', ['--session', ownedSession.zellij, 'action', 'list-clients'],
    {XDG_RUNTIME_DIR: 'runtime', XDG_CACHE_HOME: 'cache', XDG_CONFIG_HOME: 'config', TMPDIR: 'tmp', ZELLIJ_CONFIG_DIR: 'config/zellij'}));
}
