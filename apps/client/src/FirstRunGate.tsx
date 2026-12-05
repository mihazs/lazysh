import {useEffect} from 'react';
import FirstRun from './FirstRun';
import {useInbox} from './notificationStore';

type Props = {
  hosts: readonly {id: string}[];
  companionHostId?: string;
  connected: boolean;
  native: boolean;
  done: () => void;
  addHost: () => void;
  connectHost: () => void;
  openCompanion: () => void;
  openInbox: () => void;
};

/** The checklist with the inbox state it needs. The inbox is read here, not in the app root, so installations that never show the checklist never touch it. */
export default function FirstRunGate({hosts, companionHostId, connected, native, done, ...actions}: Props) {
  const inbox = useInbox();
  const monitoring = inbox.monitoring && !inbox.error;
  const companionReady = hosts.some(host => host.id === companionHostId);
  useEffect(() => {if (native && companionReady && monitoring) done();}, [native, companionReady, monitoring, done]);
  return <FirstRun hasHost={hosts.length > 0} connected={connected} companionReady={companionReady} monitoring={monitoring} native={native} {...actions}/>;
}
