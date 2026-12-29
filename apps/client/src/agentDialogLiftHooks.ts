import {clip,lastWhere,rule,unliftable,type Lift,type LiftedDialog} from './agentDialogLift';

const emptyHelp = 'This menu is read-only. To add or change a hook, edit settings.json or ask Claude. Learn more';
const matcherHelp = 'To add hooks, edit settings.json directly or ask Claude';
const hooksFooter = /^Enter to view · Esc to close$/i;
const eventsFooter = /^(?:↑\/↓ to navigate · )?Enter to open · Esc to go back$/i;

export function liftClaudeHooks(screen: readonly string[]): Lift | undefined {
  const lines = screen.map(line => line.trimEnd());
  const last = lastWhere(lines, line => !!line);
  const footer = /^ ?\[[^\]]+\] +\d/.test(lines[last] ?? '') ? lastWhere(lines, (line,index)=>index<last && !!line) : last;
  const titleRow = lastWhere(lines, (line, index) => index < footer &&
    (/^ {2,3}(?:Hooks|Hook events|[A-Z][A-Za-z]+ - Matchers)$/.test(line) ||
      (/^ {2,3}[A-Z][A-Za-z]+$/.test(line) && rule.test(lines[index - 1] ?? ''))));
  if (footer < 0 || footer - titleRow > 42) return undefined;
  const rawTitle = lines[titleRow] ?? '';
  const title = rawTitle.trim() || 'Hook details';
  const hint = [lines[footer].trim()];
  const rows = lines.slice(Math.max(0, titleRow), footer + 1);
  const bodyRows = lines.slice(titleRow + 1, footer).filter(Boolean);
  const body = bodyRows.map(line=>line.trim());
  const dialog = (details: Pick<LiftedDialog,'id'|'body'|'options'|'highlighted'|'listScroll'>): Lift => ({
    kind:'dialog', dialog:{title,hint,rows,signature:JSON.stringify(rows),...details},
  });

  if (title === 'Hooks') {
    if (body[0] !== 'no hooks yet') return undefined; // Configured hooks are handled by the existing list reader.
    if (!hooksFooter.test(hint[0]) || body.at(-1) !== '❯ All events' || body.slice(1,-1).join(' ') !== emptyHelp) return unliftable;
    return dialog({id:'hooks',body:body.slice(0,1),options:[{label:'All events'}],highlighted:0});
  }

  if (title !== 'Hook events') {
    const empty = body.indexOf('No hooks for this event yet');
    if (!title.endsWith(' - Matchers') && empty < 0) return undefined;
    // A long event description can push its heading above the viewport. Accept only the exact empty pane's footer in that case.
    if (titleRow < 0 && (!bodyRows.every(line => /^ {2,3}\S/.test(line)) ||
      !body.some(line => line.startsWith('Input to command is JSON')))) return undefined;
    if (!/^Esc to go back$/i.test(hint[0]) || empty < 0 || body.slice(empty+1).join(' ') !== matcherHelp) return unliftable;
    return dialog({id:'claude-hook-matchers',body:body.slice(0,empty+1).map(clip),options:[],highlighted:-1});
  }

  const total = /^([1-9]\d?) events · 0 with hooks$/.exec(body[0] ?? '')?.[1];
  if (!total || !eventsFooter.test(hint[0])) return unliftable;
  const previous = Number(/^↑ ([1-9]\d?) more$/.exec(body[1] ?? '')?.[1] ?? 0);
  const next = Number(/^↓ ([1-9]\d?) more$/.exec(body.at(-1) ?? '')?.[1] ?? 0);
  const events = bodyRows.slice(previous ? 2 : 1,next ? -1 : undefined);
  if (events.length < 2 || events.length%2 || previous+events.length/2+next!==Number(total)) return unliftable;
  const column = rawTitle.length-title.length;
  const options: {label:string;detail:string}[] = [];
  let highlighted = -1;
  for (let index=0;index<events.length;index+=2) {
    const event = /^(❯ |  )([A-Z][A-Za-z]+)$/.exec(events[index].slice(column));
    const detail = events[index+1];
    if (!event || !events[index].startsWith(' '.repeat(column)) || !detail.startsWith(' '.repeat(column+2))
      || !/^[A-Z]/.test(detail.trim()) || options.some(option=>option.label===event[2])) return unliftable;
    if (event[1] === '❯ ') {
      if (highlighted >= 0) return unliftable;
      highlighted = options.length;
    }
    options.push({label:event[2],detail:clip(detail.trim())});
  }
  if (highlighted < 0) return unliftable;
  return dialog({id:'claude-hook-events',body:body.slice(0,1),options,highlighted,listScroll:{previous:previous>0,next:next>0}});
}
