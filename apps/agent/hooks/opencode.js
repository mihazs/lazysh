// One metadata-only publisher for OpenCode's v1 callbacks and v2 event stream.
const lifecycle = ['session.created', 'session.updated', 'session.status', 'permission.asked', 'question.asked', 'session.deleted', 'session.error'];
// OpenCode 2.6 sends no `session.status`; its execution and step events carry the turn state instead.
const turnStates = {
  'session.execution.started': 'busy', 'session.step.started': 'busy',
  'session.execution.succeeded': 'idle', 'session.execution.interrupted': 'idle',
};

function publisher(directory) {
  const pending = [];
  const titles = new Map();
  const title = item => item.payload.type === 'session.updated';
  const routine = item => item.payload.type === 'session.status' && item.payload.properties.status?.type !== 'idle';
  let disposed = false;
  let draining;
  let child;
  const kill = () => { try { child?.kill('SIGKILL'); } catch { /* Already exited. */ } };
  async function drain() {
    while (!disposed && pending.length) {
      const item = pending.shift();
      let timeout;
      try {
        child = Bun.spawn(['lazysh-agent', 'ingest', '--agent', 'opencode'], {
          stdin: new Blob([JSON.stringify(item.payload)]), stdout: 'ignore', stderr: 'ignore',
        });
        timeout = setTimeout(kill, 3000);
        await child.exited;
      } catch { /* An unavailable companion never interrupts the agent. */ }
      finally { clearTimeout(timeout); child = undefined; item.resolve(); }
    }
  }
  function start() {
    if (!draining) draining = drain().finally(() => {
      draining = undefined;
      if (!disposed && pending.length) start();
    });
  }
  return {
    event({ event }) {
      const sessionID = event.properties?.sessionID ?? event.properties?.info?.id;
      if (disposed || !lifecycle.includes(event.type) || typeof sessionID !== 'string') return Promise.resolve();
      const info = event.properties?.info;
      if (event.type === 'session.updated' || event.type === 'session.created') {
        if (typeof info?.title !== 'string' || (info.id && info.id !== sessionID)) return Promise.resolve();
        const title = Array.from(info.title).slice(0, 512).join('');
        titles.delete(sessionID);
        if (titles.size >= 256) titles.delete(titles.keys().next().value);
        titles.set(sessionID, title);
      }
      const payload = { type: event.type === 'session.created' ? 'session.updated' : event.type, directory, properties: { sessionID, ...(titles.has(sessionID) ? { title: titles.get(sessionID) } : {}) } };
      if (event.type === 'session.deleted') titles.delete(sessionID);
      // The provider's request ID tells a second question or approval apart from a repeated report of one.
      if (event.type.endsWith('.asked') && typeof event.properties.id === 'string' && event.properties.id.length <= 128) payload.properties.requestID = event.properties.id;
      if (event.type === 'session.status') payload.properties.status = { type: event.properties.status?.type };
      const completed = new Promise(resolve => {
        // The latest title per session wins. Only adjacent routine states coalesce (titles are skipped); an idle or actionable event is an ordering barrier.
        const item = { payload, resolve };
        const same = other => other.payload.properties.sessionID === sessionID;
        if (title(item)) {
          const old = pending.findIndex(other => title(other) && same(other));
          if (old >= 0) pending.splice(old, 1)[0].resolve();
        } else {
          const last = pending.findLastIndex(other => !title(other));
          if (last >= 0 && routine(pending[last]) && routine(item) && same(pending[last])) pending.splice(last, 1)[0].resolve();
        }
        if (pending.length >= 64) {
          const routineIndex = pending.findIndex(routine);
          pending.splice(routineIndex < 0 ? 0 : routineIndex, 1)[0].resolve();
        }
        pending.push(item);
      });
      start();
      return completed;
    },
    async dispose() {
      disposed = true;
      for (const item of pending) item.resolve();
      pending.length = 0; kill();
      await draining;
    },
  };
}

export const LazyshPlugin = async ({ directory }) => publisher(directory);

export default {
  id: 'lazysh',
  server: LazyshPlugin,
  async setup({ location, event, session }) {
    const output = publisher(location.directory);
    const controller = new AbortController();
    const owned = new Map();
    const touched = new Set();
    let bootstrapping = true;
    let overflow = false;
    const remember = (id, directory) => {
      owned.delete(id);
      if (directory !== location.directory) return;
      if (owned.size >= 256) owned.delete(owned.keys().next().value);
      owned.set(id, directory);
    };
    const types = ['session.created', 'session.moved', 'session.updated', 'session.status', 'permission.asked', 'form.created', 'session.deleted', 'session.execution.failed', 'session.renamed', ...Object.keys(turnStates)];
    const running = (async () => {
      try {
        for await (const incoming of event.subscribe({ types, signal: controller.signal })) {
          if (controller.signal.aborted) break;
          const properties = incoming.type === 'form.created' ? incoming.data?.form : incoming.data;
          // Global forms are not agent sessions; never create a synthetic agent row.
          const id = properties?.sessionID;
          if (typeof id !== 'string' || id === 'global') continue;
          if (bootstrapping && !overflow) {
            touched.add(id);
            if (touched.size > 256) { overflow = true; touched.clear(); }
          }
          if (incoming.type === 'session.created' || incoming.type === 'session.moved') {
            remember(id, properties.location?.directory);
            if (incoming.type === 'session.created' && properties.location?.directory === location.directory) {
              void output.event({ event: { type: 'session.created', properties } });
            }
            continue;
          }
          const directory = incoming.location?.directory ?? owned.get(id);
          if (incoming.type === 'session.deleted') owned.delete(id);
          else if (incoming.location?.directory !== undefined) remember(id, incoming.location.directory);
          if (directory !== location.directory) continue;
          const status = turnStates[incoming.type];
          let report = { type: incoming.type, properties };
          if (status) report = { type: 'session.status', properties: { sessionID: id, status: { type: status } } };
          else if (incoming.type === 'form.created') report.type = 'question.asked';
          else if (incoming.type === 'session.execution.failed') report.type = 'session.error';
          else if (incoming.type === 'session.renamed') report = { type: 'session.updated', properties: { sessionID: id, info: { title: properties.title } } };
          void output.event({ event: report });
        }
      } catch { /* Unload or an unavailable stream must not interrupt OpenCode. */ }
    })();
    // The native SDK does not cancel this call; our wait is bounded and late results ignored.
    let timeout;
    let abort;
    const initial = (async () => {
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => session?.list({ directory: location.directory, limit: 128 })),
          new Promise(resolve => { timeout = setTimeout(resolve, 3000); }),
          new Promise(resolve => { abort = () => resolve(); controller.signal.addEventListener('abort', abort, { once: true }); }),
        ]);
        if (!controller.signal.aborted && !overflow) {
          for (const info of (result?.data ?? []).slice(0, 128)) {
            if (typeof info.id === 'string' && !touched.has(info.id)) {
              remember(info.id, info.location?.directory);
              if (info.location?.directory === location.directory) void output.event({ event: { type: 'session.created', properties: { info } } });
            }
          }
        }
      } catch { /* Inventory is optional; unattributed events remain ignored. */ }
      finally {
        clearTimeout(timeout); controller.signal.removeEventListener('abort', abort);
        bootstrapping = false; touched.clear();
      }
    })();
    return async () => {
      controller.abort();
      await output.dispose();
      await Promise.all([running, initial]);
      owned.clear();
    };
  },
};
