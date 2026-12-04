/** How far a dynamic workflow has got, read from the phases and agents the companion sent. Pure. */
import type {WorkflowAgent, WorkflowTree} from './agentWork';
import type {StatusItem} from './agentBackgroundWork';

export const isFinished = (agent: Pick<WorkflowAgent, 'state'>) => agent.state === 'done' || agent.state === 'failed' || agent.state === 'stopped';
export const workflowName = (item: StatusItem, fallback: string) => item.workflow?.name ?? (item.label || fallback);

export type WorkflowProgress = {
  /** One fill (0 to 1) per phase: the finished share of that phase's agents. A run without phases gets one segment for all agents. */
  fills: number[];
  /** The running phase, else the first one not done, else the last: 0-based, with its title. */
  phase: number; title?: string; phases: number;
  finished: number; known: number;
};

export function workflowProgress(tree: WorkflowTree): WorkflowProgress {
  const finished = tree.agents.filter(isFinished).length, known = tree.agents.length;
  const fills = tree.phases.length
    ? tree.phases.map(phase => {
      const agents = tree.agents.filter(agent => agent.phase === phase.title);
      return agents.length ? agents.filter(isFinished).length / agents.length : phase.state === 'done' ? 1 : 0;
    })
    : [known ? finished / known : 0];
  const running = tree.phases.findIndex(phase => phase.state === 'running'), open = tree.phases.findIndex(phase => phase.state !== 'done');
  const phase = running >= 0 ? running : open >= 0 ? open : Math.max(0, tree.phases.length - 1);
  return {fills, phase, title: tree.phases[phase]?.title, phases: tree.phases.length, finished, known};
}
