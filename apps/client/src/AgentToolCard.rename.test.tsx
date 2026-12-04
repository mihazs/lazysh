// @vitest-environment jsdom
import {cleanup, render, screen} from '@testing-library/react';
import {afterEach, expect, it} from 'vitest';
import AgentToolCard from './AgentToolCard';

afterEach(cleanup);

it('renders a rename-only recorded Git patch as a file card', () => {
  const patch = 'diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n';
  render(<AgentToolCard use={{name: 'patch', text: JSON.stringify({diff: patch})}} result={{text: 'done'}} live={false} />);
  expect(screen.getByText(/Renamed a → b/)).toBeTruthy();
  expect(screen.getByLabelText('0 lines added, 0 removed')).toBeTruthy();
});
