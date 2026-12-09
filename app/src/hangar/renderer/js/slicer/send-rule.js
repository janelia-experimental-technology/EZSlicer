// No direct send to a printer that's busy with a job: it goes on the queue instead (jET Shop sends
// it once the bed's been cleared). Pure, so the window and the main process share one rule
// (main.js refuses printers:print with it, so a stale window can't get round it).   npm test

// The printer's states (bambu/protocol.js) while a job is on it
export const BUSY_STATES = ['Printing', 'Preparing', 'Paused', 'Slicing'];

export const isBusy = (status) => Boolean(status && !status.error && BUSY_STATES.includes(status.state));

// A resin printer's answer from EZSlicer's engine (printer-status: state idle | printing | paused | busy)
// as one of the states above (components/printer-hub.js reads it the same way)
export const resinState = (reply) => ({ idle: 'Idle', printing: 'Printing', paused: 'Paused', busy: 'Preparing' }[reply?.state] ?? 'Idle');

// Why Send is off for this printer, or null when it can be sent to. name: the printer's name.
export function sendBlocked(status, name = 'That printer') {
  if (!isBusy(status)) return null;
  const doing = { Printing: 'is printing', Preparing: 'is starting a print', Paused: 'has a paused print', Slicing: 'is busy with a job' }[status.state];
  return `${name} ${doing}${status.job ? ` “${status.job}”` : ''} — add it to the queue`;
}

// The main process's refusal (the same words, as an error the window shows after "Couldn’t send:")
export function refuseBusy(status, name) {
  const why = sendBlocked(status, name);
  if (why) {
    const err = new Error(`${why} instead.`);
    err.busy = true;
    throw err;
  }
}
