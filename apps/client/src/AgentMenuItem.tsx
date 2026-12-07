import type {ButtonHTMLAttributes} from 'react';
import type {LucideIcon} from 'lucide-react';

/** One row of the Agent view's options menu: a decorative icon beside the label; the button keeps the label as its accessible name. */
export default function AgentMenuItem({icon: Icon, children, ...props}: ButtonHTMLAttributes<HTMLButtonElement> & {icon: LucideIcon}) {
  return <button type="button" {...props}><Icon size={18} aria-hidden="true"/><span>{children}</span></button>;
}
