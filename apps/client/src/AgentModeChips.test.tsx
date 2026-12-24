// @vitest-environment jsdom
import {cleanup, render} from '@testing-library/react';
import {afterEach, expect, it} from 'vitest';
import {AgentHeaderPills} from './AgentHeaderPills';
import {parseSession} from './agentSession';
import recorded from './test/agentModeRecorded.json';

afterEach(cleanup);

// The sessions the companion reads from recordings of the real agents (`apps/agent/tests/agent_modes.rs`).
it.each(Object.entries(recorded))('draws the mode chips of a recorded %s session before and after each change', (_agent, steps) => {
  const view = render(<AgentHeaderPills/>);
  for (const step of steps) {
    view.rerender(<AgentHeaderPills session={parseSession(step.session)}/>);
    expect([...view.container.querySelectorAll('.agent-pill')].map(pill => pill.textContent)).toEqual(step.chips);
  }
});
