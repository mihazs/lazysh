import {createElement, useEffect, useRef, type HTMLAttributes, type ReactNode} from 'react';
import {watchRegion} from './agentAutoScroll';
import {useAgentAutoScroll} from './agentAutoScrollSetting';

type Props = Omit<HTMLAttributes<HTMLElement>, 'children'> & {as: 'strong' | 'div'; label: string; resetKey?: string; children: ReactNode};

/** A header text that wraps and scrolls on its own, apart from the page and from the other region. All the text stays in the DOM, so a screen reader reads it whole without scrolling. */
export function AgentHeaderRegion({as, label, resetKey, children, ...rest}: Props) {
  const ref = useRef<HTMLElement>(null);
  const region = useRef<ReturnType<typeof watchRegion>>(undefined);
  const auto = useAgentAutoScroll();
  useEffect(() => {
    region.current = watchRegion(ref.current!, label, auto);
    return () => region.current?.destroy();
  }, [label, auto]);
  useEffect(() => { region.current?.restart(); }, [resetKey]);
  return createElement(as, {...rest, ref}, children);
}
