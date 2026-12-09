// A Windows notification from any part of Hangar (main: notify.js): Windows heads it "jET Hangar" with the logo,
// and `from` (the section, e.g. "3D Print") is the small line under the message. onClick runs when it's clicked
// (the window has already come forward). Falls back to the browser's Notification where the bridge is missing.
const handlers = new Map();
let seq = 0;
let listening = false;

export function notify(api, { title, body = '', from = '', silent = true, onClick = null } = {}) {
  if (!title) return false;
  if (api?.notify?.show) {
    if (!listening && api.notify.onClicked) {
      listening = true;
      api.notify.onClicked((id) => {
        const fn = handlers.get(id);
        handlers.delete(id);
        fn?.();
      });
    }
    const id = `n${++seq}`;
    if (onClick) handlers.set(id, onClick);
    if (handlers.size > 50) handlers.delete(handlers.keys().next().value);
    api.notify.show({ id, title, body, from, silent }).catch(() => handlers.delete(id));
    return true;
  }
  try {
    const n = new Notification(title, { body: from ? `${body}\n${from}` : body, silent });
    n.onclick = () => {
      api?.window?.focus?.();
      onClick?.();
      n.close();
    };
    return true;
  } catch {
    return false; // no system notifications here
  }
}
