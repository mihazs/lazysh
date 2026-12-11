// The reporting agent's synthetic predicates, without retaining an unbounded transcript.
function ownedAgentTurnObservation(view, turns, pane, hold, sent, typed) {
  const nodes = document.querySelectorAll(turns);
  const texts = Array.from(nodes).slice(0, 3).map(node => node.textContent ?? '');
  const watch = document.querySelector(view + ' .chat-panel')?.getAttribute('data-watch');
  return {
    view: !!document.querySelector(view),
    header: (document.querySelector(view + ' header')?.textContent ?? '').slice(0, 80),
    turnCount: nodes.length,
    running: document.querySelectorAll(turns + '[data-running=true]').length,
    holdSeen: texts[0]?.includes(hold) ?? false,
    heldFinished: texts[0]?.includes('Finished the held work.') ?? false,
    sentAnswered: texts[1]?.includes('Answered: ' + sent) ?? false,
    typedAnswered: texts[2]?.includes('Answered: ' + typed) ?? false,
    watch: ['off', 'connecting', 'live', 'delayed', 'stale', 'unsupported'].includes(watch) ? watch : 'unavailable',
    turns: texts.map(text => text.slice(0, 80)),
    pane
  };
}
