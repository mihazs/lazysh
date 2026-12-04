// @vitest-environment jsdom
import {cleanup, render, screen} from '@testing-library/react';
import {afterEach, expect, it} from 'vitest';
import AgentToolCard from './AgentToolCard';

afterEach(cleanup);

it('renders inherited-property tool names as unknown cards', () => {
  render(<><AgentToolCard use={{name: 'constructor', text: '{"value":"first"}'}} live={false} />
    <AgentToolCard use={{name: '__proto__', text: '{"value":"second"}'}} live={false} /></>);
  for (const [name, text] of [['constructor', 'first'], ['__proto__', 'second']]) {
    const card = screen.getByText(name).closest('details');
    expect(card?.getAttribute('data-kind')).toBe('other');
    expect(card?.textContent).toContain(text);
  }
});
