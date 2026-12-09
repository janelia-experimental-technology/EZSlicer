// Windows notifications from Hangar, raised here in the main process (the window asks: notify:show).
//
// Windows heads every notification with the app's name and icon, from the Start menu shortcut carrying Hangar's
// app ID ("jET Hangar.lnk"; shortcuts.js removes strays that made it say "Electron"). That header has no room of
// its own for anything else, so which part of Hangar raised it (3D Print, Deliver…) goes in the notification's
// attribution line, the small grey "from" text Windows shows under the message.
import { Notification } from 'electron';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

// The toast's XML: title, message, and the section that raised it as the attribution line. Quiet when Hangar
// already played its own sound.
export function toastXml({ title, body = '', from = '', silent = true }) {
  return '<toast><visual><binding template="ToastGeneric">'
    + `<text>${esc(title)}</text>`
    + (body ? `<text>${esc(body)}</text>` : '')
    + (from ? `<text placement="attribution">${esc(from)}</text>` : '')
    + '</binding></visual>'
    + (silent ? '<audio silent="true"/>' : '')
    + '</toast>';
}

// clicked(id): the notification was clicked (the window brings itself forward and shows the right place)
export function setUpNotify({ ipcMain, clicked, shown, platform = process.platform, make = (o) => new Notification(o), supported = () => Notification.isSupported() }) {
  const live = new Set(); // kept until closed, so they aren't collected before they're clicked
  ipcMain.handle('notify:show', (_e, msg = {}) => {
    if (!supported()) return false;
    const title = String(msg.title ?? '').slice(0, 200);
    if (!title) return false;
    const body = String(msg.body ?? '').slice(0, 600);
    const from = String(msg.from ?? '').slice(0, 60);
    const n = make(platform === 'win32'
      ? { toastXml: toastXml({ title, body, from, silent: msg.silent !== false }) }
      : { title, body: from ? `${body}\n${from}` : body, silent: msg.silent !== false });
    live.add(n);
    n.on('click', () => clicked?.(msg.id ?? null));
    n.on('close', () => live.delete(n));
    n.on('failed', () => live.delete(n));
    n.show();
    shown?.();
    return true;
  });
  return { live };
}
